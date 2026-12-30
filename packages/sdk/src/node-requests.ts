import type { EventEmitter } from 'node:events'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import https from 'node:https'
import { type Context, trace } from '@opentelemetry/api'
import { RPCType, setRPCMetadata } from '@opentelemetry/core'
import { watchAnswer } from './answered'
import { receivedSize, sentSize } from './body-size'
import { lostConnection } from './caller-left'
import { epochOf, now } from './clock'
import { contexts } from './contexts'
import { recordFailure } from './failure'
import { shapeOf } from './path'
import { receiveContext } from './propagation'
import { describeAnswer, type RequestMetadata, startRequest } from './request-span'
import { isAnswered } from './response'
import { getRuntime } from './runtime'
import { safely } from './safely'
import { type AnyFunction, wrapFunction, wrapMethod } from './wrap-function'

/** Some callers send the whole address and not only the path, as they would to a proxy */
const PATH = /^(?:\w+:\/\/[^/?#]*)?([^?#]*)/
const HOST = /^(\[[^\]]*\]|[^:]*)(?::(\d+))?$/

function describeRequest(scheme: string, { method, url = '', headers }: IncomingMessage) {
  const [, address, port] = HOST.exec(headers.host ?? '') ?? []
  return {
    'url.scheme': scheme,
    'url.path': shapeOf(PATH.exec(url)![1]!),
    'server.address': address || undefined,
    'server.port': port ? Number(port) : undefined,
    ...receivedSize(method, headers['content-length']),
  }
}

/** Every way to answer with `node:http` leaves the length here, also the ones that do not add a header the app can read */
type Counted = { _contentLength?: number | null }

/** Next.js can go on after its answer and set another status, which nobody gets. The headers say what was sent, where Node.js keeps them. */
function sentStatus(response: ServerResponse) {
  const { _header: headers } = response as { _header?: string | null }
  return Number(/^HTTP\/\S+ (\d+)/.exec(headers ?? '')?.[1] ?? response.statusCode)
}

/** Opens the span of a request. `inside` is the context for everything that the app does for it. */
function openRequest(scheme: string, request: IncomingMessage, response: ServerResponse) {
  const { method = 'GET', headers } = request
  const startedAt = now()
  const startTime = epochOf(startedAt)
  const sender = receiveContext(headers)
  const attributes = describeRequest(scheme, request)
  const span = startRequest({ method, native: 'HTTP request', startTime, attributes, sender })
  const rules = getRuntime()?.rules
  const metadata: RequestMetadata = { type: RPCType.HTTP, span, exchange: { request, response } }
  return {
    inside: setRPCMetadata(trace.setSpan(sender, span), metadata),
    fail: (error: unknown) => recordFailure(span, error),
    end() {
      // A span that never ends is never sent
      if (rules?.isShared && !metadata.isHandled) return
      // Without them the caller left before there was an answer, and the status is only what the framework starts with, such as 404 in Koa
      const answered = isAnswered(response) && !metadata.isForNobody
      const statusCode = sentStatus(response)
      metadata.connection = lostConnection(response)
      delete metadata.exchange
      const route = metadata.route ?? safely(() => rules?.routeOf?.(request) ?? metadata.routeSoFar?.())
      describeAnswer(span, method, answered ? statusCode : undefined, route)
      if (answered) span.setAttributes(sentSize(method, (response as Counted)._contentLength))
      // The error came after the answer had begun, so the caller got a part of it and a status that says nothing about that
      const isCut = statusCode < 400 && !response.writableFinished
      if (answered && (statusCode >= 500 || isCut) && metadata.error !== undefined)
        recordFailure(span, metadata.error, isCut ? 500 : statusCode)
      span.end(startTime + now() - startedAt)
    },
  }
}

/**
 * Calls what the app listens with inside the request. The functions themselves stay as they are, so the app can take them off again.
 * `watch` comes after them, so what they do, such as writing to the log, still belongs to the request.
 */
function emitInside(
  inside: Context,
  emitter: EventEmitter,
  watch?: (event: unknown, argument: unknown) => void,
) {
  const { emit } = emitter
  const emitWithin: typeof emit = (...event) => {
    try {
      return contexts.call(inside, emit, emitter, event) as boolean
    } finally {
      if (watch) contexts.with(inside, () => safely(() => watch(event[0], event[1])))
    }
  }
  // Not enumerable, so a copy of the request as in `{ ...request }` has nothing of ours
  Object.defineProperty(emitter, 'emit', { value: emitWithin, configurable: true, writable: true })
}

const watched = new WeakSet<IncomingMessage>()

/** Follows a request until its connection is done with it. The events are seen where they are sent, so the app finds no listeners but its own. */
function watchRequest(scheme: string, request: IncomingMessage, response: ServerResponse) {
  // The app can hand a request to another server of its own, with an event like the one of Node.js
  if (watched.has(request) || getRuntime()?.rules?.isMeasured?.(request) === false) return undefined
  watched.add(request)
  const { inside, fail, end } = openRequest(scheme, request, response)
  const answered = watchAnswer(response)
  emitInside(inside, request)
  emitInside(inside, response, (event, argument) => {
    if (event === 'error') fail(argument)
    if (event === 'finish' || event === 'close') answered()
    if (event === 'close') end()
  })
  return inside
}

/**
 * For apps on `node:http`, whichever framework is on top. A server says with an event that a request came in.
 * Node.js sends it from the connection, which carries one request after the other.
 */
export function traceNodeRequests() {
  for (const [scheme, { Server }] of Object.entries({ http, https })) {
    wrapMethod(Server.prototype as { emit: AnyFunction }, 'emit', (emit) =>
      wrapFunction(emit, (call, [event, request, response]) => {
        const inside = event === 'request' ? safely(() => watchRequest(scheme, request, response)) : undefined
        return inside ? contexts.with(inside, call) : call()
      }),
    )
  }
}

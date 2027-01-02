import type { EventEmitter } from 'node:events'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import https from 'node:https'
import type { Duplex } from 'node:stream'
import type { Context } from '@opentelemetry/api'
import { isWatched, watchAnswer } from './answered'
import { sentSize } from './body-size'
import { lostConnection, saysCallerLeft } from './caller-left'
import { contexts } from './contexts'
import { contentTypeOf, sentStatus } from './node-answers'
import { isMeasured, openRequest } from './node-request-span'
import { watchUpgrade } from './node-upgrades'
import { isAnswered } from './response'
import { safely } from './safely'
import { type AnyFunction, wrapFunction, wrapMethod } from './wrap-function'

/** Every way to answer with `node:http` leaves the length here, also the ones that do not add a header the app can read */
type Counted = { _contentLength?: number | null }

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

/** Follows a request until its connection is done with it. The events are seen where they are sent, so the app finds no listeners but its own. */
function watchRequest(scheme: string, request: IncomingMessage, response: ServerResponse) {
  // The app can hand a request to another server of its own, with an event like the one of Node.js
  if (isWatched(response) || !isMeasured(request)) return undefined
  const { inside, metadata, start, fail, end } = openRequest(scheme, request, { request, response })
  const answered = watchAnswer(response, start)

  function endWithConnection() {
    metadata.connection = lostConnection(response)
    const contentType = contentTypeOf(response)
    // Without headers the caller left before there was an answer, and the status is only what the framework starts with, such as 404 in Koa
    if (!isAnswered(response) || metadata.isForNobody) return end({ status: undefined, contentType })
    const status = sentStatus(response)
    const isCut = status < 400 && !response.writableFinished
    const { errored } = response
    // What the app broke its answer off with, such as the error of a stream
    if (isCut && errored && !saysCallerLeft(response, errored)) metadata.error ??= errored
    end({
      status,
      contentType,
      isCut,
      size: sentSize(request.method, (response as Counted)._contentLength),
    })
  }

  emitInside(inside, request)
  emitInside(inside, response, (event, argument) => {
    if (event === 'error') fail(argument)
    if (event === 'finish' || event === 'close') answered()
    if (event === 'close') endWithConnection()
  })
  return inside
}

/** What a server says when a request came in. One that asks for another protocol comes without a `ServerResponse`. */
function watchEvent(
  scheme: string,
  event: string,
  request: IncomingMessage,
  answer: ServerResponse | Duplex,
) {
  if (event === 'request') return watchRequest(scheme, request, answer as ServerResponse)
  if (event === 'upgrade') return watchUpgrade(scheme, request, answer as Duplex)
  return undefined
}

/**
 * For apps on `node:http`, whichever framework is on top. A server says with an event that a request came in.
 * Node.js sends it from the connection, which carries one request after the other.
 */
export function traceNodeRequests() {
  for (const [scheme, { Server }] of Object.entries({ http, https })) {
    wrapMethod(Server.prototype as { emit: AnyFunction }, 'emit', (emit) =>
      wrapFunction(emit, (call, [event, request, answer]) => {
        const inside = safely(() => watchEvent(scheme, event, request, answer))
        return inside ? contexts.with(inside, call) : call()
      }),
    )
  }
}

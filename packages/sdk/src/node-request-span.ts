import type { IncomingMessage } from 'node:http'
import { type Attributes, trace } from '@opentelemetry/api'
import { RPCType, setRPCMetadata } from '@opentelemetry/core'
import { AnswerStart } from './answer-start'
import { receivedSize } from './body-size'
import { epochOf, now } from './clock'
import { recordFailure } from './failure'
import { shapeOf } from './path'
import { receiveContext } from './propagation'
import { describeAnswer, type Exchange, type RequestMetadata, startRequest } from './request-span'
import { getRuntime } from './runtime'
import { safely } from './safely'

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

/** What the caller got */
type Sent = {
  /** Missing when it left before there was an answer */
  status: number | undefined
  /** Only a part of the answer went out, so the status says nothing about how it ended */
  isCut?: boolean
  contentType?: string | null
  size?: Attributes
}

/** Opens the span of a request. `inside` is the context for everything that the app does for it. */
export function openRequest(scheme: string, request: IncomingMessage, exchange?: Exchange) {
  const { method = 'GET', headers } = request
  const startedAt = now()
  const startTime = epochOf(startedAt)
  const sender = receiveContext(headers)
  const attributes = describeRequest(scheme, request)
  const span = startRequest({ method, native: 'HTTP request', startTime, attributes, sender })
  const rules = getRuntime()?.rules
  const metadata: RequestMetadata = { type: RPCType.HTTP, span, exchange }
  const start = new AnswerStart(startedAt)
  return {
    inside: setRPCMetadata(trace.setSpan(sender, span), metadata),
    metadata,
    start,
    fail: (error: unknown) => recordFailure(span, error),
    end({ status, isCut = false, contentType = null, size = {} }: Sent) {
      const endedAt = now()
      metadata.endedAt = endedAt
      delete metadata.exchange
      // A span that never ends is never sent
      if (rules?.isShared && !metadata.isHandled) return
      const route = metadata.route ?? safely(() => rules?.routeOf?.(request) ?? metadata.routeSoFar?.())
      describeAnswer(span, method, status, route)
      span.setAttributes(size)
      start.describe(span, { method, statusCode: status ?? null, contentType }, endedAt)
      const failedWith = isCut ? 500 : (status ?? 0)
      if (failedWith >= 500 && metadata.error !== undefined) recordFailure(span, metadata.error, failedWith)
      span.end(startTime + endedAt - startedAt)
    },
  }
}

/** Some requests only matter to the framework, such as those for the files that it built */
export const isMeasured = (request: IncomingMessage) => getRuntime()?.rules?.isMeasured?.(request) !== false

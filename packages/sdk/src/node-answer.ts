import { type ClientRequest, type IncomingMessage, ServerResponse } from 'node:http'
import type { Span } from '@opentelemetry/api'
import type { ReadableSpan } from '@opentelemetry/sdk-trace'
import { receivedSize, sentSize } from './body-size'

/** Every way to answer with `node:http` leaves the length here, also the ones that do not add a header the app can read */
type Counted = { _contentLength?: number | null }

/** For apps on `node:http`. The instrumentation calls this for outgoing requests too, which are not what the app received. */
export function recordAnswer(
  span: Span,
  request: ClientRequest | IncomingMessage,
  response: IncomingMessage | ServerResponse,
) {
  if (!(response instanceof ServerResponse) || !('headers' in request)) return
  const { method, headers } = request
  span.setAttributes(receivedSize(method, headers['content-length']))
  if (response.headersSent) span.setAttributes(sentSize(method, (response as Counted)._contentLength))
  // The caller left before there was an answer, and this is only what the framework starts with, such as 404 in Koa
  else delete (span as unknown as ReadableSpan).attributes['http.response.status_code']
}

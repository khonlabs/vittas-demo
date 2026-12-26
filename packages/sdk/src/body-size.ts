import { type ClientRequest, type IncomingMessage, ServerResponse } from 'node:http'
import type { Attributes, Span } from '@opentelemetry/api'

/** Without the `content-length` header, a body comes in parts and nobody knows its size before the end */
const lengthOf = (header: string | null | undefined) =>
  header && /^\d+$/.test(header) ? Number(header) : undefined

/** These have no body, and so no header about it */
const WITHOUT_BODY = ['GET', 'HEAD']

export const receivedSize = (method: string | undefined, header: string | null | undefined): Attributes => ({
  'http.request.body.size': lengthOf(header) ?? (WITHOUT_BODY.includes(method ?? '') ? 0 : undefined),
})

/** An answer to HEAD tells how long the body would be, and leaves it out */
const sentSize = (method: string | undefined, size: number | null | undefined): Attributes => ({
  'http.response.body.size': method === 'HEAD' ? 0 : (size ?? undefined),
})

/**
 * Bun works out the length only when it sends the answer, after the request has ended here. A body that is in memory can tell it before:
 * a copy of the answer shares it, so there is nothing to wait for. `isWhole` has to be certain, because a copy of a stream changes how the app sends it.
 */
function measure(response: Response, isWhole: boolean) {
  const declared = lengthOf(response.headers.get('content-length'))
  if (declared !== undefined || !isWhole || typeof Bun === 'undefined' || response.bodyUsed) return declared
  const body = Bun.peek(response.clone().blob())
  return body instanceof Blob ? body.size : undefined
}

export const answeredSize = (method: string, response: Response, isWhole: boolean) =>
  sentSize(method, measure(response, isWhole))

/** Every way to answer with `node:http` leaves the length here, also the ones that do not add a header the app can read */
type Counted = { _contentLength?: number | null }

/** For apps on `node:http`. The instrumentation calls this for outgoing requests too, which are not what the app received. */
export function recordSizes(
  span: Span,
  request: ClientRequest | IncomingMessage,
  response: IncomingMessage | ServerResponse,
) {
  if (!(response instanceof ServerResponse) || !('headers' in request)) return
  const { method, headers } = request
  span.setAttributes({
    ...receivedSize(method, headers['content-length']),
    ...sentSize(method, (response as Counted)._contentLength),
  })
}

import type { ServerResponse } from 'node:http'
import type { Context } from '@opentelemetry/api'
import { requestOf } from './entry'
import type { OwnRequest, RequestMetadata } from './request-span'

/** The status that nginx writes to its log when the caller did not wait for the answer */
export const CALLER_LEFT = 499

/** An error can be inside itself, which must not hang */
const MAX_CAUSES = 5

/** What the connection of a request failed with, or undefined while the caller is there or has the whole answer */
export function lostConnection({ req: request, writableFinished, errored }: ServerResponse) {
  const { socket } = request
  // Libraries can hear of it before the request and the response do
  if (writableFinished || !socket?.destroyed) return undefined
  // An app that gives up its answer with `response.destroy(error)` closes the connection with its own error
  return [request.errored, socket.errored].filter((error) => error !== errored)
}

/** An app can put an error into one of its own, such as "The upload failed" */
function* causesOf(error: unknown) {
  for (let depth = 0; error instanceof Error && depth < MAX_CAUSES; depth++) {
    yield error
    error = error.cause
  }
}

function isAboutConnection(error: unknown, connection: unknown[]) {
  if (!(error instanceof Error)) return false
  // Writing to a caller who has left fails, such as with EPIPE.
  // A database or another service can be lost with the same code, so a cause has to be the very error of this connection.
  for (const cause of causesOf(error)) if (connection.includes(cause)) return true
  const { code, type } = error as { code?: unknown; type?: unknown }
  // `pipeline()` has a code for it, and what reads the body in Express and Koa has a type.
  // Multer and `response.sendFile()` only have this message for themselves, because axios has the code of the second for a time limit.
  return (
    error.name === 'AbortError' ||
    error.message === 'Request aborted' ||
    type === 'request.aborted' ||
    code === 'ERR_STREAM_PREMATURE_CLOSE'
  )
}

/**
 * Whether an error only says that the caller left during an upload or a download, which is no failure of the app.
 * Any other error is one, also when nobody waits for the answer anymore.
 */
export function saysCallerLeft(response: ServerResponse, error: unknown) {
  const connection = lostConnection(response)
  return connection !== undefined && isAboutConnection(error, connection)
}

/** The same for work inside a request, which often hears of it when the request is over already */
export function saysCallerLeftIn(inside: Context, error: unknown) {
  const { exchange, connection, hasLeft } = (requestOf(inside) ?? {}) as Partial<RequestMetadata & OwnRequest>
  if (exchange) return saysCallerLeft(exchange.response, error)
  return hasLeft?.() ? isAboutConnection(error, []) : !!connection && isAboutConnection(error, connection)
}

/** Without `node:http`, an app answers a caller who is gone like any other. Only the error that it does so for tells. */
export function answerNobody(inside: Context) {
  const request = requestOf(inside) as OwnRequest | undefined
  if (request?.hasLeft && !request.over) request.isForNobody = true
}

import type { ServerResponse } from 'node:http'
import type { Context } from '@opentelemetry/api'
import { getRPCMetadata } from '@opentelemetry/core'
import type { RequestMetadata } from './request-span'

/** The status that nginx writes to its log when the caller did not wait for the answer */
export const CALLER_LEFT = 499

/** How `pipeline()` and `response.sendFile()` say it */
const LEFT_CODES: unknown[] = ['ERR_STREAM_PREMATURE_CLOSE', 'ECONNABORTED']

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

function isAboutConnection(error: unknown, connection: unknown[], depth = 0): boolean {
  if (!(error instanceof Error) || depth === MAX_CAUSES) return false
  // Writing to a caller who has left fails, such as with EPIPE
  if (connection.includes(error)) return true
  // Multer has no code for it
  const isAborted = error.name === 'AbortError' || error.message === 'Request aborted'
  if (isAborted || LEFT_CODES.includes((error as { code?: unknown }).code)) return true
  // An app can put it into an error of its own, such as "The upload failed"
  return isAboutConnection(error.cause, connection, depth + 1)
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
  const { exchange, connection } = (getRPCMetadata(inside) ?? {}) as Partial<RequestMetadata>
  if (exchange) return saysCallerLeft(exchange.response, error)
  return connection !== undefined && isAboutConnection(error, connection)
}

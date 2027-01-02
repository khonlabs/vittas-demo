/** Answers that are read while they are written, so their end says nothing about how long the caller waited */
const OPEN_ENDED_TYPES = new Set([
  'text/event-stream',
  'application/x-ndjson',
  'application/ndjson',
  'application/jsonl',
  'application/jsonlines',
  'application/x-jsonlines',
  'application/json-seq',
  'application/stream+json',
  'multipart/x-mixed-replace',
])
/** From here on the connection belongs to another protocol, such as a WebSocket */
export const SWITCHING_PROTOCOLS = 101

/** What the header starts with. OpenTelemetry sends a header as a list, such as `["text/event-stream; charset=utf-8"]`. */
const MEDIA_TYPE = /^(?:\[")?([\w.+-]+\/[\w.+-]+)/

/** Whether an answer goes on until someone ends it. One that is only sent in parts, such as a page or a file, does not. */
export function isOpenEnded(statusCode: number | null, contentType: string | null = null) {
  const [, mediaType = ''] = MEDIA_TYPE.exec(contentType ?? '') ?? []
  return statusCode === SWITCHING_PROTOCOLS || OPEN_ENDED_TYPES.has(mediaType.toLowerCase())
}

/** What an SDK sees of a request. Times are in milliseconds from its start. */
export type Answer = {
  method: string
  statusCode: number | null
  contentType: string | null
  /** When the headers left the app. Null when they never did. */
  headersMs: number | null
  /** When the first part of the body left the app. Null when none did. */
  firstPartMs: number | null
  endMs: number
}

/**
 * The value of `fw.answered_ms`, or null for a request that does not get one.
 * The SDK of every language works it out like this, and proves it with the examples in `sdks/open-ended.json`.
 *
 * A GET is a subscription, and nothing may happen for hours after the app has accepted it. Every other method asks for something,
 * such as a tool of an MCP server, and some apps send the headers before they start to work on it.
 */
export function answeredMsOf({
  method,
  statusCode,
  contentType,
  headersMs,
  firstPartMs,
  endMs,
}: Answer): number | null {
  if (!isOpenEnded(statusCode, contentType)) return null
  const isAccepted = statusCode === SWITCHING_PROTOCOLS || method === 'GET' || method === 'HEAD'
  return (isAccepted ? headersMs : firstPartMs) ?? endMs
}

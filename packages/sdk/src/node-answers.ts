import { ServerResponse } from 'node:http'
import { hasPart } from './answer-start'
import { startOf } from './answered'
import { wrapFunction, wrapMethod } from './wrap-function'

/** Every way to answer ends up in one of these. Headers that the app has only set, such as with `writeHead()`, wait for the first of them. */
const SENDING = ['flushHeaders', 'write', 'end'] as const

/** Notes when the headers and the first part of an answer leave the app */
export function traceNodeAnswers() {
  for (const method of SENDING)
    wrapMethod(ServerResponse.prototype, method, (original) =>
      wrapFunction(original, (call, [argument], response) => {
        const start = startOf(response as ServerResponse)
        if (hasPart(argument)) start?.sendPart()
        else start?.sendHeaders()
        return call()
      }),
    )
}

/** The status at the start of an answer as text */
export function statusIn(head: string) {
  const [, status] = /^HTTP\/\S+ (\d+)/.exec(head) ?? []
  return status === undefined ? undefined : Number(status)
}

/** What `writeHead()` got is only in the text that Node.js sends, unless the app had set a header before. Bun always knows it. */
export function contentTypeOf(response: ServerResponse) {
  const header = response.getHeader('content-type')
  if (header !== undefined) return String(header)
  const { _header: sent } = response as { _header?: string | null }
  return /^content-type: *(.*)$/im.exec(sent ?? '')?.[1] ?? null
}

/** Next.js can go on after its answer and set another status, which nobody gets. The headers say what was sent, where Node.js keeps them. */
export function sentStatus(response: ServerResponse) {
  const { _header: sent } = response as { _header?: string | null }
  return statusIn(sent ?? '') ?? response.statusCode
}

import type { Span } from '@opentelemetry/api'
import { type Answer, answeredMsOf, FW } from '@vittas/semantics'
import { now } from './clock'

/** An empty part is no part, and `end()` of `node:http` also takes a function */
export const hasPart = (sent: unknown) =>
  (typeof sent === 'string' || ArrayBuffer.isView(sent)) && (sent as string | Uint8Array).length !== 0

/** Notes when an answer began. Only one that stays open is told apart by it, and nobody knows that before it is over. */
export class AnswerStart {
  readonly #startedAt: number
  #headersMs: number | null = null
  #firstPartMs: number | null = null

  constructor(startedAt: number) {
    this.#startedAt = startedAt
  }

  /** The headers leave the app now */
  sendHeaders() {
    this.#headersMs ??= now() - this.#startedAt
  }

  /** A part of the body leaves the app now, and the headers with it at the latest */
  sendPart() {
    if (this.#firstPartMs !== null) return
    this.sendHeaders()
    this.#firstPartMs = now() - this.#startedAt
  }

  /** Says when the answer began, if it is one that stays open */
  describe(span: Span, answer: Pick<Answer, 'method' | 'statusCode' | 'contentType'>, endedAt: number) {
    const answeredMs = answeredMsOf({
      ...answer,
      headersMs: this.#headersMs,
      firstPartMs: this.#firstPartMs,
      endMs: endedAt - this.#startedAt,
    })
    if (answeredMs !== null) span.setAttribute(FW.answeredMs, answeredMs)
  }
}

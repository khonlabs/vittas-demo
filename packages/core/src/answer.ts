import { FW, isOpenEnded } from '@vittas/semantics'
import type { Span } from './span'

type Answered = Pick<Span, 'attributes'> & { layer: string }

/** HTTP status, or null for a background job and when the app says none */
export function statusCodeOf({ attributes, layer }: Answered) {
  if (layer === 'job') return null
  const code = Number(attributes['http.response.status_code'])
  return Number.isInteger(code) && code >= 100 && code <= 999 ? code : null
}

/** Not every framework marks a step as failed when its answer says so */
export const hasFailed = (span: Answered & Pick<Span, 'failed'>) =>
  span.failed || (statusCodeOf(span) ?? 0) >= 500

export type AnswerTimes = {
  /** How long the caller waited, which for an open-ended answer is until it began */
  durationMs: number
  /** How long an open-ended answer went on after that. Null for every other answer. */
  streamMs: number | null
}

/** When the answer began, counted from the start of the request. Null when its end is what the caller waited for. */
function answeredAfter(span: Span) {
  const said = span.attributes[FW.answeredMs]
  const answeredMs = Number(said)
  if (said && answeredMs >= 0) return Math.min(answeredMs, span.durationMs)
  // Plain OpenTelemetry has no word for when an answer began. Taking the whole stream instead would make one of them look slower than any real answer.
  return isOpenEnded(statusCodeOf(span), span.attributes['http.response.header.content-type']) ? 0 : null
}

export function answerTimesOf(span: Span): AnswerTimes {
  const answeredMs = answeredAfter(span)
  return answeredMs === null
    ? { durationMs: span.durationMs, streamMs: null }
    : { durationMs: answeredMs, streamMs: span.durationMs - answeredMs }
}

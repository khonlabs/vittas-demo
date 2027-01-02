import type { Span, SpanError } from '@vittas/contracts'
import { type Step, stepsOf } from '../queries/outline'
import { mostInteresting } from './answer'

/** What the steps may take of an answer, which also has the log and the measurements of the request */
const MAX_STEPS = 22_000

/** The layers that an error went through all have it, so only the first step says everything about it */
type StepError = SpanError | Pick<SpanError, 'type' | 'fingerprint'>

/**
 * The steps of a trace from top to bottom, with their depth.
 * A trace with too many steps keeps the ones that failed or took the most time themselves.
 */
export function outlineOf(spans: Span[]) {
  const known = new Set<string>()
  const errorOf = ({ error }: Span): StepError | null => {
    if (!error || !known.has(error.fingerprint)) {
      if (error) known.add(error.fingerprint)
      return error
    }
    return { type: error.type, fingerprint: error.fingerprint }
  }

  const written = ({ span, depth, times, duration, self }: Step) => ({
    depth,
    service: span.service,
    layer: span.layer,
    name: span.name,
    start: span.start,
    duration,
    self,
    ...(span.failed && { failed: true }),
    // It waited in a queue, so it is not part of the time of the request
    ...(span.queued && { queued: true }),
    ...(times > 1 && { times }),
    error: errorOf(span),
    attributes: span.attributes,
  })

  const steps = stepsOf(spans, ({ attributes }) => attributes['db.query.text']).map(written)
  const kept = mostInteresting(
    steps,
    MAX_STEPS,
    (a, b) => Number(!a.failed) - Number(!b.failed) || b.self - a.self,
  )
  return { steps: kept, omittedSteps: steps.length - kept.length }
}

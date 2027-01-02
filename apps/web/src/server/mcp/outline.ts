import type { Span, SpanError } from '@vittas/contracts'
import { mostInteresting } from './answer'

/** What the steps may take of an answer, which also has the log and the measurements of the request */
const MAX_STEPS = 22_000

/** The layers that an error went through all have it, so only the first step says everything about it */
type StepError = SpanError | Pick<SpanError, 'type' | 'fingerprint'>

type Step = Pick<Span, 'service' | 'layer' | 'name' | 'start' | 'duration' | 'self'> & {
  /** How many steps this one is inside of */
  depth: number
  failed?: true
  /** This step waited in a queue, so it is not part of the time of the request */
  queued?: true
  /** The same query one after another counts as one step, with the times added up */
  times?: number
  error: StepError | null
  attributes: Span['attributes']
}

const queryOf = (span: Span | undefined) => span?.attributes['db.query.text']

/**
 * The steps of a trace from top to bottom, with their depth. A model follows that better than ids of parents.
 * A trace with too many steps keeps the ones that failed or took the most time themselves.
 */
export function outlineOf(spans: Span[]) {
  const childrenOf = Map.groupBy(spans, (span) => span.parentId)
  const steps: Step[] = []
  const known = new Set<string>()

  const errorOf = ({ error }: Span): StepError | null => {
    if (!error || !known.has(error.fingerprint)) {
      if (error) known.add(error.fingerprint)
      return error
    }
    return { type: error.type, fingerprint: error.fingerprint }
  }

  const visit = (siblings: Span[], depth: number) => {
    let previous: { span: Span; step: Step } | undefined
    for (const span of siblings) {
      const children = childrenOf.get(span.id) ?? []
      const query = queryOf(span)
      if (previous && query && query === queryOf(previous.span) && !span.failed && !children.length) {
        const { step } = previous
        step.times = (step.times ?? 1) + 1
        step.duration += span.duration
        step.self += span.self
        continue
      }
      const { service, layer, name, start, duration, self, attributes } = span
      const step: Step = {
        depth,
        service,
        layer,
        name,
        start,
        duration,
        self,
        ...(span.failed && { failed: true }),
        ...(span.queued && { queued: true }),
        error: errorOf(span),
        attributes,
      }
      steps.push(step)
      // The same query after one that failed is the app trying again, which has to show how that went
      previous = span.failed ? undefined : { span, step }
      visit(children, depth + 1)
    }
  }
  visit(childrenOf.get(null) ?? [], 0)

  const kept = mostInteresting(
    steps,
    MAX_STEPS,
    (a, b) => Number(!a.failed) - Number(!b.failed) || b.self - a.self,
  )
  return { steps: kept, omittedSteps: steps.length - kept.length }
}

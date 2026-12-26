import type { Span } from '@vitthas/contracts'

/** More than this costs an assistant a lot to read and rarely says more. */
const MAX_STEPS = 150

type Step = Pick<Span, 'service' | 'layer' | 'name' | 'start' | 'duration' | 'self' | 'error'> & {
  /** How many steps this one is inside of */
  depth: number
  failed?: true
  /** This step waited in a queue, so it is not part of the time of the request */
  queued?: true
  /** The same query one after another counts as one step, with the times added up */
  times?: number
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
      const { service, layer, name, start, duration, self, error, attributes } = span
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
        error,
        attributes,
      }
      steps.push(step)
      previous = { span, step }
      visit(children, depth + 1)
    }
  }
  visit(childrenOf.get(null) ?? [], 0)

  if (steps.length <= MAX_STEPS) return { steps, omittedSteps: 0 }
  const byInterest = steps.toSorted((a, b) => Number(!a.failed) - Number(!b.failed) || b.self - a.self)
  const kept = new Set(byInterest.slice(0, MAX_STEPS))
  return { steps: steps.filter((step) => kept.has(step)), omittedSteps: steps.length - kept.size }
}

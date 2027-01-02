import type { Span } from '@vittas/contracts'

/** A span, or the same query several times one after another, with the times added up */
export type Step = {
  span: Span
  /** The step that this one is inside of */
  parent: Step | null
  /** How many steps this one is inside of */
  depth: number
  times: number
  duration: number
  self: number
}

/**
 * The steps of a trace from top to bottom, for a model. It follows that better than ids of parents.
 * `queryOf` gives what has to be equal for two spans to be the same query, and nothing for what is not a query.
 */
export function stepsOf(spans: Span[], queryOf: (span: Span) => string | undefined): Step[] {
  const childrenOf = Map.groupBy(spans, (span) => span.parentId)
  const steps: Step[] = []

  const visit = (siblings: Span[], parent: Step | null) => {
    let previous: Step | undefined
    for (const span of siblings) {
      const children = childrenOf.get(span.id) ?? []
      const query = queryOf(span)
      if (previous && query && query === queryOf(previous.span) && !span.failed && !children.length) {
        previous.times += 1
        previous.duration += span.duration
        previous.self += span.self
        continue
      }
      const { duration, self } = span
      const step = { span, parent, depth: parent ? parent.depth + 1 : 0, times: 1, duration, self }
      steps.push(step)
      // The same query after one that failed is the app trying again, which has to show how that went
      previous = span.failed ? undefined : step
      visit(children, step)
    }
  }
  visit(childrenOf.get(null) ?? [], null)
  return steps
}

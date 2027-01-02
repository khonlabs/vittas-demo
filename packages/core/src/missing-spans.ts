import { isEntrySpan, NO_EARLIER_PARTS } from './assemble'
import { isUncaught, type Span } from './span'

/**
 * What this trace is probably still missing.
 *
 * - `parent` The step around it in the same service. The SDK sends spans when they end, so children always arrive before parents. The request is still running, unless an error has ended the app.
 * - `service` The other side of a call between services. Each service sends on its own schedule, or the other side may not be connected here at all.
 */
export type Missing = 'nothing' | 'service' | 'parent'

/** Calls to a service, and jobs put in a queue, of which nothing has arrived */
export function unansweredCalls(spans: Span[]) {
  const parents = new Set(spans.map((span) => span.parentSpanId))
  return spans.filter((span) => span.layer === 'external' && !parents.has(span.spanId))
}

export function missingFrom(spans: Span[], { rootSeen, complete } = NO_EARLIER_PARTS): Missing {
  const received = new Set(spans.map((span) => span.spanId))
  const orphans = spans.filter((span) => span.parentSpanId !== null && !received.has(span.parentSpanId))
  const running = !spans.some(isUncaught)
  const requests = orphans.filter((span) => isEntrySpan(span, null))
  const hasLooseSteps = requests.length < orphans.length && !complete
  if (hasLooseSteps && running) return 'parent'
  // Work in a queue can start at any time, so there is nothing to wait for
  const awaitsAnswer = unansweredCalls(spans).some((span) => span.kind !== 'producer')
  return awaitsAnswer || hasLooseSteps || (requests.length > 0 && !rootSeen) ? 'service' : 'nothing'
}

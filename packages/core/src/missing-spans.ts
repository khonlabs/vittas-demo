import { isCalledFrom, isOver, NO_EARLIER_PARTS } from './earlier-parts'
import { isEntrySpan, isUncaught, type Span } from './span'

/**
 * What this trace is probably still missing.
 *
 * - `parent` The step around it in the same service. The SDK sends spans when they end, so children always arrive before parents. The request is still running, unless an error has ended the app.
 * - `service` The other side of a call between services. Each service sends on its own schedule, or the other side may not be connected here at all.
 */
export type Missing = 'nothing' | 'service' | 'parent'

/**
 * Calls to a service, and jobs put in a queue, of which nothing has arrived. When two libraries measure the same call, only the inner one waits.
 * Anything else inside of a call, such as connecting, is no answer.
 */
export function unansweredCalls(spans: Span[]) {
  const answers = spans.filter((span) => span.layer === 'external' || isEntrySpan(span, null))
  const answered = new Set(answers.map((span) => span.parentSpanId))
  return spans.filter((span) => span.layer === 'external' && !answered.has(span.spanId))
}

/** Work in a queue can start at any time, so there is nothing to wait for */
const isAwaited = (call: Span) => call.kind !== 'producer'

export function missingFrom(spans: Span[], earlier = NO_EARLIER_PARTS): Missing {
  const received = new Set(spans.map((span) => span.spanId))
  const orphans = spans.filter((span) => span.parentSpanId !== null && !received.has(span.parentSpanId))
  const running = !spans.some(isUncaught)
  const requests = orphans.filter((span) => isEntrySpan(span, null))
  const hasLooseSteps = requests.length < orphans.length && !isOver(earlier)
  if (hasLooseSteps && running) return 'parent'
  const awaitsCaller = requests.some((span) => !isCalledFrom(earlier, span))
  return hasLooseSteps || awaitsCaller || unansweredCalls(spans).some(isAwaited) ? 'service' : 'nothing'
}

/**
 * What still waits for another service, with everything above and below it. `isRecent` says whether the other side can still be on its way.
 * Without that side, a request would count as the start of a trace and a call as one that nobody answered.
 */
export function awaitingService(spans: Span[], isRecent: (span: Span) => boolean) {
  const byId = new Map(spans.map((span) => [span.spanId, span]))
  const parentOf = (span: Span) => byId.get(span.parentSpanId ?? '')
  const childrenOf = Map.groupBy(spans, (span) => span.parentSpanId)
  const requests = spans.filter((span) => span.parentSpanId && !parentOf(span) && isEntrySpan(span, null))
  const waiting = new Set<Span>()
  for (const span of [...requests, ...unansweredCalls(spans).filter(isAwaited)].filter(isRecent))
    for (let at: Span | undefined = span; at && !waiting.has(at); at = parentOf(at)) waiting.add(at)
  // A Set also visits what is added on the way
  for (const span of waiting) for (const child of childrenOf.get(span.spanId) ?? []) waiting.add(child)
  return waiting
}

import type { ErrorImpact } from '@vittas/contracts'
import { impactsOf, type Step } from './handled-errors'

/** A step as it was stored, with the ID by which the steps inside it know it */
export type StoredStep = Step['span'] & { spanId: string; failed: boolean }
type StoredError = { spanId: string; type: string; message: string }

/** A step and the request or job it worked for */
type Followed<Request> = Step & { span: StoredStep; request: Request }

/**
 * Follows errors that were stored before the request or job around them had ended. Says which one that was, and what they
 * did to it. `errors` are all of the trace, because a request that failed can have failed because of another one.
 * Those that lead to no request are left out, such as in one that still runs.
 */
export function followErrors<Found extends StoredError, Request extends StoredStep>(
  errors: Found[],
  steps: StoredStep[],
  requests: Request[],
): { error: Found; request: Request; impact: ErrorImpact }[] {
  const requestOf = new Map(requests.map((request) => [request.spanId, request]))
  // As a step, a request also says what it failed with. It is only there when its trace was kept.
  const stored = new Map<string, StoredStep>([...requests, ...steps].map((step) => [step.spanId, step]))
  const followed = new Map<string, Followed<Request> | null>()

  function follow(spanId: string): Followed<Request> | null {
    const known = followed.get(spanId)
    if (known !== undefined) return known
    // In broken data, steps can be inside each other
    followed.set(spanId, null)
    const span = stored.get(spanId)
    if (!span) return null
    const own = requestOf.get(spanId)
    const parent = own || span.parentSpanId === null ? null : follow(span.parentSpanId)
    const request = own ?? parent?.request
    if (!request) return null
    const step = { span, failed: span.failed, parent, request } as Followed<Request>
    step.entry = parent?.entry ?? step
    step.start = parent?.start ?? step
    followed.set(spanId, step)
    return step
  }

  const raised = errors.flatMap((error) => {
    const step = follow(error.spanId)
    // The stack only matters without a request
    return step ? [{ ...error, error, stack: [], steps: [step] }] : []
  })
  const { impactOf } = impactsOf(raised)
  return raised.map((one) => ({
    error: one.error,
    request: one.steps[0]!.request,
    impact: impactOf(one),
  }))
}

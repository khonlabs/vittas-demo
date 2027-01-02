import type { ErrorImpact, StackFrame } from '@vittas/contracts'
import { worstImpact } from './impact'
import { isUncaught, type Span } from './span'
import { hasSameClock, type Timed } from './step-time'

/** What is needed to know about a step to follow an error through it */
export type Step = {
  span: Timed & Pick<Span, 'parentSpanId' | 'statusMessage' | 'attributes'>
  failed: boolean
  parent: Step | null
  /** The request or job it worked for, which is itself for one of those */
  entry: Step | null
  /** Where the work began that this was waited for in */
  start: Step
}

/** One error, with every step that recorded it, the innermost first */
export type Raised = { type: string; message: string; stack: StackFrame[]; steps: Step[] }

/** An error thrown this soon after another one ended a step was most likely made from it, as in `catch { throw new CartError() }` */
const RETHROWN_MS = 5

/**
 * Code that calls itself without an end has more steps inside each other, and following every error through all of them takes seconds.
 * An error that got this far counts as one that failed its request.
 */
const MAX_DEPTH = 200

const endOf = ({ span }: Step) => span.startMs + span.durationMs

/** The step around this one. None for a job, because whoever queued it had moved on already. */
const around = (step: Step) => (step === step.start ? null : step.parent)

/** The errors that each step failed with. SDKs record an error once, and the steps around it have its message in their status. */
function errorsByStep<E extends Raised>(errors: E[]) {
  const found = new Map<Step, Set<E>>()
  const add = (step: Step, error: E) => {
    const known = found.get(step)
    if (known) known.add(error)
    else found.set(step, new Set([error]))
  }
  for (const error of errors) {
    for (const step of error.steps) add(step, error)
    if (!error.message) continue
    for (let step = around(error.steps.at(-1)!); step; step = around(step))
      if (step.span.statusMessage === error.message) add(step, error)
  }
  return found
}

/** The steps that failed because of an error. It ends at the first one that went on well, or that failed with something else. */
function reachOf<E extends Raised>(error: E, byStep: Map<Step, Set<E>>) {
  const reached = new Set<Step>()
  const same = new Set([error])
  const passes = (step: Step, inner: Step | null) => {
    if (!step.failed) return false
    const own = [...(byStep.get(step) ?? [])]
    if (own.length === 0 || own.some((one) => same.has(one))) return true
    // Clocks of different machines differ, but a call fails because of the service that it went to
    const sameClock = inner && hasSameClock(inner.span, step.span)
    const isRethrown = !sameClock || endOf(step) - endOf(inner) <= RETHROWN_MS
    if (!isRethrown) return false
    const made = own.filter(({ steps }) => steps[0] === step)
    for (const one of made) same.add(one)
    return made.length > 0
  }
  for (const first of error.steps) {
    let inner: Step | null = null
    let step: Step | null = first
    for (let depth = 0; step && !reached.has(step) && passes(step, inner); depth++) {
      reached.add(step)
      if (depth === MAX_DEPTH) {
        if (first.entry) reached.add(first.entry)
        break
      }
      inner = step
      step = around(step)
    }
  }
  return reached
}

/**
 * What the errors of a trace did to the work around them. `errors` has the innermost first.
 *
 * An error is handled when a step around it ended well, or failed with something else, and its request or job was fine
 * or is known to have failed because of another error. What can't be told counts as the worse one.
 */
export function impactsOf<E extends Raised>(errors: E[]) {
  const byStep = errorsByStep(errors)
  const reaches = new Map(errors.map((error) => [error, reachOf(error, byStep)]))
  /** The innermost error that made each step fail */
  const failedWith = new Map<Step, E>()
  for (const [error, reached] of reaches)
    for (const step of reached) if (!failedWith.has(step)) failedWith.set(step, error)

  function impactAt({ span, entry, start }: Step, error: E): ErrorImpact {
    if (isUncaught(span)) return 'uncaught'
    if (!entry) {
      // The step around it comes with a later part of the trace, or never
      if (start.span.parentSpanId !== null) return 'unknown'
      return error.stack.some((frame) => frame.inApp) ? 'unknown' : 'background'
    }
    if (!entry.failed) return 'handled'
    return !failedWith.has(entry) || reaches.get(error)!.has(entry) ? 'failed' : 'handled'
  }
  return {
    failedWith,
    impactOf: (error: E) => worstImpact(error.steps.map((step) => impactAt(step, error))),
  }
}

import { type Context, trace } from '@opentelemetry/api'
import type { Step } from './step'

/** An app may load the SDK as both ESM and CommonJS, and a step of one copy can be inside a step of the other */
const STEP = Symbol.for('vittas.step')

/** OpenTelemetry does not export the key of the current span, so ask which one it reads */
let SPAN: symbol | undefined
trace.getSpan({ getValue: (key: symbol) => void (SPAN = key) } as Context)

/** The step that work in this context belongs to */
export const enclosing = (context: Context) => context.getValue(STEP) as Step | undefined

/**
 * A context that points at another step later, for code that goes on after a step has ended without calling anything of ours.
 * A step has to remember where it started, so it keeps what this points at now.
 */
export abstract class MovingContext implements Context {
  abstract readonly current: Context

  getValue(key: symbol) {
    return this.current.getValue(key)
  }

  setValue(key: symbol, value: unknown) {
    return this.current.setValue(key, value)
  }

  deleteValue(key: symbol) {
    return this.current.deleteValue(key)
  }
}

/** The context as it is now. The other copy of the SDK has a class of its own, so this goes by the field. */
export const settle = (context: Context) =>
  'current' in context ? (context as MovingContext).current : context

/**
 * The context of what comes after a step. It is the one around the step, plus what the app put in the context meanwhile, such as baggage.
 * A span that the app opened around what comes next stays around it.
 */
export function contextAfter(step: Step, around: Context, running: Context) {
  const active = settle(running)
  // An app can also go on from elsewhere, such as from the callback of another request that gave a connection back
  if (active === step.context || enclosing(active) !== step) return around
  if (trace.getSpan(active) !== step.span) return active
  const span = trace.getSpan(around)
  return (span ? trace.setSpan(active, span) : trace.deleteSpan(active)).setValue(STEP, enclosing(around))
}

/**
 * The context inside a step. The usual way, `trace.setSpan`, needs a span for every step and copies all values each time.
 * This one makes the span when someone asks for it, because most steps are too short to be sent.
 */
export class StepContext implements Context {
  readonly #step: Step
  /** Everything but the span and the step, so the contexts of steps inside steps do not hold on to each other */
  readonly #rest: Context

  /** `parent` has to be one from `settle` */
  constructor(step: Step, parent: Context) {
    this.#step = step
    this.#rest = parent instanceof StepContext ? parent.#rest : parent
  }

  getValue(key: symbol) {
    if (key === STEP) return this.#step
    return key === SPAN ? this.#step.span : this.#rest.getValue(key)
  }

  setValue(key: symbol, value: unknown) {
    return this.#copy().setValue(key, value)
  }

  deleteValue(key: symbol) {
    return this.#copy().deleteValue(key)
  }

  #copy() {
    return trace.setSpan(this.#rest, this.#step.span).setValue(STEP, this.#step)
  }

  /** Copying would make the span of a step that is too short to need one */
  static leave(context: Context) {
    return context instanceof StepContext ? context.#rest : context
  }
}

/** The context without steps and spans */
export const leaveSteps = (context: Context) =>
  trace.deleteSpan(StepContext.leave(settle(context))).deleteValue(STEP)

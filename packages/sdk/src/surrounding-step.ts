import type { Context } from '@opentelemetry/api'
import { FW } from '@vittas/semantics'
import { now } from './clock'
import { contexts } from './contexts'
import { endWhenSettled, markNew } from './promises'
import { safely } from './safely'
import { type EndFailed, NOTABLE_MS, startStep, type Step, type StepOptions, type Timed } from './step'
import { MovingContext } from './step-context'

/** The code after `await next()` runs in the same context as the code before it, so the context itself has to move on to another step */
class StepsOfFunction extends MovingContext {
  current: Context

  constructor(current: Context) {
    super()
    this.current = current
  }
}

type Watch = {
  onFail: (end: EndFailed, error: unknown) => void
  /** The last error that the function answered itself and so did not throw */
  answeredError?: () => unknown
  /** Whether a function behind this one has failed with it. A framework can also refuse the call of `next()`, and then nobody else did. */
  isFromBehind?: (error: unknown) => boolean
}

/**
 * One function that a request passes in Hono or Koa. Middleware works twice, before `next()` and after it, and the functions behind it run in between.
 * Those are two steps, so neither of them counts the time of the others. The second one is only sent when it did something.
 */
export class SurroundingStep implements Timed {
  #options: StepOptions
  readonly #watch: Watch
  /** What the function runs in, also after `next()` */
  readonly context: StepsOfFunction
  /** An error that was there before belongs to another function */
  #oldError: unknown
  /** An error of the functions behind this one, which passes through it on the way out */
  #passingError: unknown
  #step: Step
  #state: 'before next' | 'waiting' | 'after next' | 'done' = 'before next'

  constructor(options: StepOptions, step: Step, watch: Watch) {
    this.#options = options
    this.#watch = watch
    this.#oldError = watch.answeredError?.()
    this.#step = step
    this.context = new StepsOfFunction(step.context)
  }

  run<T>(fn: () => T): T {
    return contexts.with(this.context, fn)
  }

  rename(name: string) {
    this.#step.describe({ name })
  }

  /** For a framework that tells only later what the function is */
  describe(options: StepOptions) {
    this.#options = options
    const { name, layer, native, attributes } = options
    this.#step.describe({ name, attributes: { ...attributes, [FW.layer]: layer, [FW.native]: native } })
  }

  /** The functions behind this one become its siblings, not its children. Each call in between would be one more line in the stack of their errors. */
  next<T>(next: () => T): T {
    this.#step.end()
    this.#state = 'waiting'
    const around = contexts.enter(this.#step.exit(() => contexts.active()))
    let passed: T
    try {
      passed = next()
    } finally {
      contexts.enter(around)
    }
    // Every function that can return a Promise of its own is timed, so any other one is what the framework has just made
    if (passed instanceof Promise) markNew(passed)
    return endWhenSettled(this.#step, passed, (error) =>
      safely(() => {
        if (this.#watch.isFromBehind?.(error) ?? true) this.#passingError = error
        this.#resume()
      }),
    )
  }

  #resume() {
    if (this.#state !== 'waiting') return
    this.#state = 'after next'
    this.#oldError = this.#watch.answeredError?.()
    const { name, ...options } = this.#options
    const step = this.#step.exit(() =>
      startStep({ ...options, name: `${name} after next()`, notableMs: NOTABLE_MS }),
    )
    if (!step) return
    this.#step = step
    this.context.current = step.context
  }

  end(thrown?: unknown) {
    safely(() => {
      const answered = this.#watch.answeredError?.()
      const own = thrown === this.#passingError ? undefined : thrown
      const error = own ?? (answered === this.#oldError ? undefined : answered)
      // Who answered the request is worth knowing, however fast it was
      if (this.#state === 'before next') this.#step.keep()
      // It failed without waiting for the functions behind it, as `timeout()` does
      if (error !== undefined) this.#resume()
      this.#state = 'done'
      const step = this.#step
      const endedAt = now()
      if (error === undefined) step.end()
      else this.#watch.onFail((answeredWith) => step.end(error, endedAt, answeredWith), error)
    })
  }
}

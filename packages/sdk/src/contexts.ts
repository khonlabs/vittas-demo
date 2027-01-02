import { AsyncLocalStorage } from 'node:async_hooks'
import { type Context, ROOT_CONTEXT } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { isLongOver, leaveEntry } from './entry'

type Callable = (...args: never[]) => unknown

/**
 * Does the same as the one of OpenTelemetry, but calls the function itself, where that one needs three more calls for it.
 * An error lists only its last 10 callers, and a function that calls itself has a limited stack.
 */
export class Contexts extends AsyncLocalStorageContextManager {
  readonly #current = new AsyncLocalStorage<Context | undefined>()

  /** Everything that asks where it belongs asks here, so what runs long after a request or job is outside of it for steps, logs and metrics alike */
  override active() {
    const active = this.#current.getStore() ?? ROOT_CONTEXT
    return isLongOver(active) ? leaveEntry(active) : active
  }

  /** Goes into a context and returns the one from before, which has to be entered again in a `finally` */
  enter(inside: Context | undefined) {
    const around = this.#current.getStore()
    this.#current.enterWith(inside)
    return around
  }

  /** Calls a function inside a context, which async work that follows keeps */
  call<F extends Callable>(inside: Context, fn: F, self: unknown, args: Parameters<F>) {
    const around = this.enter(inside)
    try {
      return Reflect.apply(fn, self, args) as ReturnType<F>
    } finally {
      this.enter(around)
    }
  }

  override with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
    inside: Context,
    fn: F,
    self?: ThisParameterType<F>,
    ...args: A
  ): ReturnType<F> {
    return this.call(inside, fn as unknown as Callable, self, args as never) as ReturnType<F>
  }

  override disable() {
    this.#current.disable()
    return super.disable()
  }
}

/** An app may load the SDK as both ESM and CommonJS. The two copies have to know about the same work. */
const KEY = Symbol.for('vittas.contexts')
const shared = globalThis as { [KEY]?: Contexts }

/**
 * The work that is running right now, as the SDK sees it. The global `context` of OpenTelemetry belongs to the app,
 * which may have set it up for something else, so the SDK never asks that one.
 */
export const contexts = (shared[KEY] ??= new Contexts())

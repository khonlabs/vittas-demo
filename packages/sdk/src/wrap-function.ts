import type { Context } from '@opentelemetry/api'
import { contexts } from './contexts'
import { endWhenSettled, failureOf, markNew } from './promises'
import { safely } from './safely'
import type { Step, Timed } from './step'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- wraps user functions without knowing their types
export type AnyFunction = (...args: any[]) => any

/** An app may load the SDK as both ESM and CommonJS. The second copy must not wrap what the first one has wrapped. */
const KEY = Symbol.for('vittas.originals')
const shared = globalThis as { [KEY]?: WeakMap<AnyFunction, AnyFunction> }
const originals = (shared[KEY] ??= new WeakMap())

/** For code that times the call itself, so the same work does not show up twice */
export const originalOf = <F extends AnyFunction>(fn: F) => (originals.get(fn) as F | undefined) ?? fn

/**
 * Whether every call makes a Promise that nobody else has. The class of a function alone does not say so,
 * because decorators and libraries such as `mimic-function` give their own function the prototype of the one they stand in for.
 */
export const isAsync = (fn: AnyFunction) =>
  Object.prototype.toString.call(fn) === '[object AsyncFunction]' &&
  /^async\b/.test(Function.prototype.toString.call(fn))

/** Classes, functions in the old style and those that hold data of their own, such as an Express app or a mock, have more than these */
const isPlain = (fn: AnyFunction) => Reflect.ownKeys(fn).every((key) => key === 'length' || key === 'name')

/**
 * Makes a wrapper look like the function that it stands in for, also to libraries that read the name, the argument count or the source text.
 * Wrappers are written as methods, because those cannot be called with `new` either.
 * A Proxy does this by itself and also passes on everything else, but it costs a call three times as much and an error two more lines.
 */
function standInFor<F extends AnyFunction>(original: F, wrapper: AnyFunction): F {
  const text = { value: () => Function.prototype.toString.call(original), configurable: true, writable: true }
  if (isPlain(original)) {
    Object.defineProperties(wrapper, { ...Object.getOwnPropertyDescriptors(original), toString: text })
    // An `async` function has a class of its own
    const type = Object.getPrototypeOf(original)
    if (type !== Function.prototype) Object.setPrototypeOf(wrapper, type)
    originals.set(wrapper, original)
    return wrapper as F
  }
  const proxy = new Proxy(original, {
    apply: (_, self, args) => Reflect.apply(wrapper, self, args),
    get: (fn, key) => (key === 'toString' ? text.value : Reflect.get(fn, key)),
  })
  originals.set(proxy, original)
  return proxy
}

/** `call` runs the original function with the original arguments, or with new ones passed to it. `self` is its `this`. */
export type Around<F extends AnyFunction> = (
  call: (args?: Parameters<F>) => ReturnType<F>,
  args: Parameters<F>,
  self: unknown,
) => ReturnType<F>

/** Runs `around` in place of a function. The caller sees no difference. */
export function wrapFunction<F extends AnyFunction>(original: F, around: Around<F>): F {
  if (originals.has(original)) return original
  const isNew = isAsync(original)
  const { wrapper } = {
    wrapper(this: unknown, ...args: Parameters<F>) {
      return around(
        (replaced = args) => {
          const result = Reflect.apply(original, this, replaced)
          if (isNew) markNew(result)
          return result
        },
        args,
        this,
      )
    },
  }
  return standInFor(original, wrapper)
}

/** What the instrumentations of OpenTelemetry leave on a wrapper of theirs */
type Theirs = { __original?: AnyFunction; __unwrap?: () => void }

/**
 * Replaces a method of Node.js or a driver, which the OpenTelemetry of the app may replace as well.
 * That one takes its own wrapper off and puts on a new one each time it sees the library being loaded. When ours is on top it would not find its own,
 * and the app would send every query twice. So taking it off from under ours works too.
 */
export function wrapMethod<K extends string>(
  owner: Record<K, AnyFunction>,
  name: K,
  wrap: (original: AnyFunction) => AnyFunction,
) {
  const replaced = owner[name] as AnyFunction & Theirs
  owner[name] = wrap(replaced)
  const { __original: original, __unwrap: unwrap } = replaced
  if (!original || !unwrap) return
  replaced.__unwrap = () => {
    owner[name] = original
    wrapMethod(owner, name, wrap)
  }
}

/** A step, or what stands for one while a function runs */
export type Measured = Timed & { readonly context: Context }

/** Ends the step when the work is done. It returns what the app gets, which is the result itself whenever others can know it. */
export type Finish<S extends Measured = Step> = <T>(step: S, result: T) => T

/** Finds what to call each time, for a function that the app can replace later where the wrapper does not stand */
export type Latest = () => AnyFunction

/** Returns nothing for a call that is not measured */
export type Start<F extends AnyFunction, S extends Measured> = (
  args: Parameters<F>,
  self: unknown,
) => S | undefined

/**
 * Times every call of a function as one step, unless it has one already. The return value and thrown errors are the same as without timing.
 * `finish` is for frameworks that return something other than a Promise.
 */
export const traceFunction = <F extends AnyFunction, S extends Measured = Step>(
  original: F,
  start: Start<F, S>,
  finish?: Finish<S>,
  latest?: Latest,
): F => (originals.has(original) ? original : addStep(original, start, finish, latest))

/** The same for a function that needs one more step, such as a method of `traceService` that is the handler of a route too */
export function addStep<F extends AnyFunction, S extends Measured = Step>(
  original: F,
  start: Start<F, S>,
  finish: Finish<S> = endWhenSettled,
  latest?: Latest,
): F {
  const isNew = isAsync(original)
  const { wrapper } = {
    wrapper(this: unknown, ...args: Parameters<F>) {
      const run = latest ? latest() : original
      const step = safely(() => start(args, this))
      if (!step) return Reflect.apply(run, this, args)
      let result: unknown
      // Every method of the app is called here, so it adds one line to the stack of an error and not two
      const around = contexts.enter(step.context)
      try {
        result = Reflect.apply(run, this, args)
      } catch (error) {
        step.end(failureOf(error))
        throw error
      } finally {
        contexts.enter(around)
      }
      if (isNew && run === original) markNew(result as object)
      return finish(step, result)
    },
  }
  return standInFor(original, wrapper)
}

/** Times one call of a function that is not worth replacing. `finish` is the same as for `traceFunction`. */
export function traceCall<T, S extends Timed = Timed>(
  step: S | undefined,
  call: () => T,
  finish: (step: S, result: T) => T = endWhenSettled,
): T {
  if (!step) return call()
  let result: T
  try {
    result = step.run(call)
  } catch (error) {
    step.end(failureOf(error))
    throw error
  }
  if (isAsync(call)) markNew(result as object)
  return finish(step, result)
}

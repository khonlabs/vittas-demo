import { nameOf } from './layer-of'
import { describeQueueJob, isQueueJob } from './queues'
import { safely } from './safely'
import { applyShared, NOTABLE_MS, startJob, startStep, traceCall } from './step'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- wraps user functions without knowing their types
export type AnyFunction = (...args: any[]) => any

const originals = new WeakMap<AnyFunction, AnyFunction>()

/** `call` runs the original function with the original arguments, or with new ones passed to it. `self` is its `this`. */
export type Around<F extends AnyFunction> = (
  call: (args?: Parameters<F>) => ReturnType<F>,
  args: Parameters<F>,
  self: unknown,
) => ReturnType<F>

/** For code that times the call itself, so the same work does not show up twice */
export const originalOf = <F extends AnyFunction>(fn: F) => (originals.get(fn) as F | undefined) ?? fn

/** Only these return a Promise that nobody else has seen yet. A function that was bound or is behind a Proxy looks native too, but not under its own name. */
const isAsyncOrNative = (fn: AnyFunction) =>
  Object.prototype.toString.call(fn) === '[object AsyncFunction]' ||
  Function.prototype.toString.call(fn) === `function ${fn.name}() { [native code] }`

/**
 * A Proxy keeps the name, the argument count and any properties that other libraries put on the function.
 * It also keeps the source text, which Elysia reads to see what a handler needs.
 */
export function wrapFunction<F extends AnyFunction>(original: F, around: Around<F>): F {
  if (originals.has(original)) return original
  const run: typeof applyShared = isAsyncOrNative(original) ? Reflect.apply : applyShared
  const wrapper = new Proxy(original, {
    apply: (fn, self, args) =>
      around((replaced = args as Parameters<F>) => run(fn, self, replaced), args as Parameters<F>, self),
    get: (fn, key) => (key === 'toString' ? () => fn.toString() : Reflect.get(fn, key)),
  })
  originals.set(wrapper, original)
  return wrapper
}

const BASES = new Set<object>([Object.prototype, Function.prototype])

/** Methods of an object, including inherited ones. Getters are left out, because reading them may have side effects. */
function* methodsOf(target: object): Generator<[name: string, method: AnyFunction]> {
  const seen = new Set(['constructor'])
  for (let owner = target; owner && !BASES.has(owner); owner = Object.getPrototypeOf(owner)) {
    for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(owner))) {
      if (seen.has(name)) continue
      seen.add(name)
      if (typeof value === 'function') yield [name, value]
    }
  }
}

/** Replaces methods with what `replace` returns. Inherited methods are placed on `target`, so the parent class stays unchanged. */
export function replaceMethods(
  target: object,
  replace: (name: string, method: AnyFunction) => AnyFunction | undefined,
) {
  for (const [name, method] of methodsOf(target)) {
    const replacement = replace(name, method)
    if (!replacement || replacement === method) continue
    const own = Object.getOwnPropertyDescriptor(target, name) ?? { writable: true, configurable: true }
    // A frozen object or `import * as orders` cannot change, so it works as before, without steps
    Reflect.defineProperty(target, name, { ...own, value: replacement })
  }
}

type Class = abstract new (...args: never[]) => object

/** `import * as orders` has no constructor */
const nameOfClass = (service: object) =>
  nameOf((typeof service === 'function' ? service : (service.constructor ?? Object)) as AnyFunction)

/**
 * Times every method of this service as the provider layer. Works with objects, classes and static methods.
 *
 * ```ts
 * export const orders = traceService({ list, create }, 'orders')
 * traceService(OrderService)
 * ```
 */
export function traceService<C extends Class>(service: C): C
export function traceService<T extends object>(service: T, name: string): T
export function traceService(service: object, name = nameOfClass(service)) {
  const trace = (method: string, fn: AnyFunction) =>
    wrapFunction(fn, (call) =>
      traceCall(
        startStep({
          name: `${name}.${method}`,
          layer: 'provider',
          native: 'service function',
          notableMs: NOTABLE_MS,
        }),
        call,
      ),
    )
  replaceMethods(service, trace)
  if (typeof service === 'function') replaceMethods(service.prototype, trace)
  return service
}

/** A job of BullMQ says which request it came from, and how long it had to wait */
const describeMessage = (message: unknown) =>
  isQueueJob(message) ? safely(() => describeQueueJob(message)) : undefined

/**
 * One background job, such as a queue message or a cron run. Every run is its own trace,
 * except a job of BullMQ that comes soon after the request that added it with `traceQueue`.
 *
 * ```ts
 * new Worker('receipts', traceJob('receipts', async (job) => { ... }))
 * ```
 */
export const traceJob = <F extends AnyFunction>(name: string, run: F): F =>
  wrapFunction(run, (call, [message]) =>
    traceCall(startJob({ name, native: 'job', ...describeMessage(message) }), call),
  )

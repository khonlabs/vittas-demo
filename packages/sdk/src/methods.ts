import { nameOf } from './layer-of'
import { endWhenSettled } from './promises'
import { describeQueueJob, isQueueJob } from './queues'
import { safely } from './safely'
import { NOTABLE_MS, startJob, startStep } from './step'
import { type AnyFunction, type Latest, traceFunction } from './wrap-function'

const BASES = new Set<object>([Object.prototype, Function.prototype])

type Method = [name: string, method: AnyFunction]

/** `hidden` are names that are not looked at. Getters are left out, because reading them may have side effects. */
function ownMethodsOf(owner: object, hidden = new Set(['constructor'])): Method[] {
  const members = Object.entries(Object.getOwnPropertyDescriptors(owner)).filter(
    ([name]) => !hidden.has(name),
  )
  return members.flatMap(([name, { value }]) => (typeof value === 'function' ? [[name, value]] : []))
}

/** Whether `for...in` finds this */
export function isListed(target: object, name: string) {
  for (const key in target) if (key === name) return true
  return false
}

function methodsOf(target: object): Method[] {
  const hidden = new Set(['constructor'])
  const methods: Method[] = []
  for (let owner = target; owner && !BASES.has(owner); owner = Object.getPrototypeOf(owner)) {
    methods.push(...ownMethodsOf(owner, hidden))
    for (const name of Object.getOwnPropertyNames(owner)) hidden.add(name)
  }
  return methods
}

/** `latest` is for a method that is inherited */
type Replace = (name: string, method: AnyFunction, latest?: Latest) => AnyFunction | undefined

function replaceEach(target: object, methods: Method[], replace: Replace) {
  const parent = Object.getPrototypeOf(target) as object
  for (const [name, method] of methods) {
    const own = Object.getOwnPropertyDescriptor(target, name)
    const replacement = replace(name, method, own ? undefined : latestOf(parent, name))
    if (!replacement || replacement === method) continue
    // `for...in` finds the methods of a class in the old style, and still has to
    const inherited = { writable: true, configurable: true, enumerable: isListed(parent, name) }
    // A frozen object or `import * as orders` cannot change, so it works as before, without steps
    Reflect.defineProperty(target, name, { ...(own ?? inherited), value: replacement })
  }
}

/** Replaces methods with what `replace` returns. Inherited methods are placed on `target`, so the parent class stays unchanged. */
export const replaceMethods = (target: object, replace: Replace) =>
  replaceEach(target, methodsOf(target), replace)

/** The same without the inherited methods */
export const replaceOwnMethods = (target: object, replace: Replace) =>
  replaceEach(target, ownMethodsOf(target), replace)

/** The same for a single method */
export const replaceMethod = (
  target: object,
  method: string,
  replace: (original: AnyFunction) => AnyFunction | undefined,
) => replaceMethods(target, (name, original) => (name === method ? replace(original) : undefined))

/** Methods whose steps have the name of their class, and how to find the function that each of them stands for */
const named = new WeakMap<AnyFunction, Latest>()

/** The app can replace a method on the parent class later, as a plugin of an ORM or a test does, and that counts for every child */
const latestOf =
  (parent: object, name: string): Latest =>
  () => {
    const method = Reflect.get(parent, name) as AnyFunction
    return named.get(method)?.() ?? method
  }

/**
 * Replaces the methods of a class or an object with ones that have a step of their own.
 * An inherited method that has one already gets another with the name of the child.
 * What the SDK changed in a library stays, such as the method of `ConsoleLogger` that prints.
 */
export const traceMethods = (target: object, trace: Replace) =>
  replaceMethods(target, (name, method, latest) => {
    const original = latest?.() ?? method
    const traced = trace(name, original, latest)
    if (traced && traced !== original) named.set(traced, latest ?? (() => original))
    return traced
  })

type Class = abstract new (...args: never[]) => object

/** A class inside an object is a value, and one that stands in for it could not reach its private members */
const isClass = (fn: AnyFunction) => /^class\b/.test(Function.prototype.toString.call(fn))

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
 *
 * A build that makes files smaller takes away the names of classes. `traceService(OrderService, 'orders')` keeps one.
 */
export function traceService<C extends Class>(service: C): C
export function traceService<T extends object>(service: T, name: string): T
export function traceService(service: object, name = nameOfClass(service)) {
  const trace = (fn: AnyFunction, stepName: string, latest?: Latest) => {
    const step = {
      name: stepName,
      layer: 'provider',
      native: 'service function',
      notableMs: NOTABLE_MS,
    } as const
    return traceFunction(fn, () => startStep(step), endWhenSettled, latest)
  }
  // An arrow function or an `async` one is the whole service
  if (typeof service === 'function' && !service.prototype) return trace(service as AnyFunction, name)
  const traceMethod: Replace = (method, fn, latest) =>
    isClass(fn) ? undefined : trace(fn, [name, method].filter(Boolean).join('.'), latest)
  // This runs while the app loads its files, and one that cannot be measured still has to load
  safely(() => traceMethods(service, traceMethod))
  if (typeof service === 'function') safely(() => traceMethods(service.prototype, traceMethod))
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
  traceFunction(run, ([message]) => startJob({ name, native: 'job', ...describeMessage(message) }))

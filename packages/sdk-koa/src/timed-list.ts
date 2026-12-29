import type { Middleware } from './koa'

/** What stands in for a function of the app, and that function */
const originals = new WeakMap<Middleware, Middleware>()

const originalOf = <T>(value: T) => (originals.get(value as Middleware) ?? value) as T

/**
 * Koa and `koa-mount` call the functions of an app by their place in this list, so there they get the timed ones.
 * The list itself keeps the functions of the app, and all its methods work on those. So the app can add some at any time, find them again and take them off.
 */
export function timedList(list: Middleware[], time: (middleware: Middleware) => Middleware): Middleware[] {
  const timed = new WeakMap<Middleware, Middleware>()

  const timeOnce = (middleware: Middleware) => {
    // The app can have copied a timed function from another list
    const original = originalOf(middleware)
    const added = time(original)
    timed.set(middleware, added)
    if (added !== original) originals.set(added, original)
    return added
  }

  return new Proxy(list, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key)
      if (typeof value !== 'function' || key === 'constructor') return value
      if (!Object.hasOwn(target, key)) return value.bind(target) as unknown
      // Nothing may stand in for what is in a frozen list
      if (Object.isFrozen(target)) return value
      return timed.get(value as Middleware) ?? timeOnce(value as Middleware)
    },
    set: (target, key, value) => Reflect.set(target, key, originalOf(value)),
  })
}

import { safely } from '@vittas/sdk'
import { type App, type Middleware, routerOf } from './koa'

/** What stands in for a function in an app or a router, and what the app gave */
const given = new WeakMap<Middleware, Middleware>()

/** The function as the app gave it, which has the name */
export const asGiven = (middleware: Middleware) => given.get(middleware) ?? middleware

/** All functions in a router */
const inside = (middleware: Middleware) => routerOf(middleware)?.stack.flatMap(({ stack }) => stack) ?? []

/**
 * OpenTelemetry and Sentry put a function without a name in place of each one that the app adds, also of those in a router.
 * They do so inside `app.use()`, so what it gets and what is there afterwards tells which one stands for which.
 */
export function rememberGiven(app: App) {
  const { use } = app
  const useAndRemember: App['use'] = function (this: App, middleware, ...rest) {
    const before = safely(() => [...inside(middleware), middleware])
    const result = use.call(this, middleware, ...rest)
    safely(() => {
      const after = [...inside(middleware), app.middleware.at(-1)!]
      if (before?.length !== after.length) return
      for (const [index, fn] of after.entries())
        if (fn !== before[index]) given.set(fn, asGiven(before[index]!))
    })
    return result
  }
  Object.defineProperty(app, 'use', {
    value: useAndRemember,
    configurable: true,
    // A method of the class is not one of the fields that the app finds on its own
    enumerable: Object.keys(app).includes('use'),
    writable: true,
  })
}

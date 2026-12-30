import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AnyFunction } from '@vittas/sdk'

/** The parts of Koa and its routers that the adapter uses. They are written down here, so the adapter accepts every version. */

/** With `compose` of its own, an app can pass anything on */
export type Next = (...given: unknown[]) => Promise<unknown>

export type Middleware = ((context: Context, next: Next) => unknown) & {
  /** Name of an old generator function that `koa-convert` turned into this one */
  _name?: string
  /** Only on what `router.routes()` returns */
  router?: Router
  /** On what `router.param()` made it is the name of the parameter */
  param?: unknown
}

export type Context = {
  app: App
  /** What Koa makes for each context, and `req` is what it got from Node.js */
  request: object
  req: IncomingMessage
  res: ServerResponse
  method: string
  path: string
  host: string
  body?: unknown
  /** 404 until the app has an answer */
  status: number
  onerror: (error: unknown) => void
  /** The router that is working on the request */
  router?: Router
  /** What the routers found for the path, with the entries for other methods too */
  matched?: Layer[]
  /** Where `koa-mount` has put the app or router that is working on the request. It stays there afterwards. */
  mountPath?: string
  /** From a library for templates, such as `@ladjs/koa-views` */
  render?: AnyFunction
}

/** What `router.get()` or `router.use()` added */
export type Layer = {
  path: string | RegExp
  /** Empty for middleware */
  methods: string[]
  paramNames: unknown[]
  /** Middleware for all paths. Since `@koa/router` 16. */
  pathless?: boolean
  stack: Middleware[]
}

/** `@koa/router` and `koa-router` */
export type Router = {
  opts: { prefix?: string; routerPath?: string; exclusive?: unknown }
  stack: Layer[]
  /** Only the last route that matches answers, and not the first one. Since `@koa/router` 12. With `'specificity'` it is the one with the fewest parameters, since 16. */
  exclusive?: boolean
  match: (path: string, method: string, host?: string) => { path: Layer[] }
  /** Since `@koa/router` 9 */
  matchHost?: (host: string) => boolean
}

/** All functions of an app joined into one */
export type Run = (context: Context, next?: Next) => Promise<unknown>

export type App = {
  middleware: Middleware[]
  use: (middleware: Middleware, ...rest: unknown[]) => unknown
  handleRequest: (context: Context, run: Run) => Promise<unknown>
  /** What the context of every request inherits from */
  context: Context
}

/** Other routers keep their routes in their own way, so they are seen as one function */
export const isRouter = (router: Router | undefined): router is Router =>
  Array.isArray(router?.stack) && typeof router.match === 'function'

/** A function can be a Proxy that refuses to be asked */
export function routerOf(middleware: Middleware) {
  try {
    return isRouter(middleware.router) ? middleware.router : undefined
  } catch {
    return undefined
  }
}

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AnyFunction } from '@vitthas/sdk'

/** The parts of Koa and its routers that the adapter uses. They are written down here, so the adapter accepts every version. */

export type Next = () => Promise<unknown>

export type Middleware = ((context: Context, next: Next) => unknown) & {
  /** Name of an old generator function that `koa-convert` turned into this one */
  _name?: string
  /** Only on what `router.routes()` returns */
  router?: Router
  /** Only on what `router.param()` made. The name of the parameter. */
  param?: string
}

export type Context = {
  app: object
  req: IncomingMessage
  res: ServerResponse
  method: string
  path: string
  host: string
  /** The router that is working on the request */
  router?: Router
  /** What the routers found for the path, with the entries for other methods too */
  matched?: Layer[]
  /** From a library for templates, such as `@ladjs/koa-views` */
  render?: AnyFunction
}

/** What `router.get()` or `router.use()` added */
export type Layer = {
  path: string | RegExp
  /** Empty for middleware */
  methods: string[]
  stack: Middleware[]
}

/** `@koa/router` and `koa-router` */
export type Router = {
  opts: { prefix?: string; routerPath?: string }
  stack: Layer[]
  match: (path: string, method: string, host?: string) => { path: Layer[] }
}

export type Run = (context: Context) => Promise<unknown>

export type App = {
  middleware: Middleware[]
  use: (middleware: Middleware) => App
  handleRequest: (context: Context, run: Run) => Promise<unknown>
  /** What every context inherits from */
  context: { onerror: (error: unknown) => void }
}

/** Other routers keep their routes in their own way, so they are seen as one function */
export const routerOf = ({ router }: Middleware) =>
  router && Array.isArray(router.stack) && typeof router.match === 'function' ? router : undefined

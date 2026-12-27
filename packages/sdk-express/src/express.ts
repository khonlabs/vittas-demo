import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AnyFunction, Next } from '@vitthas/sdk'

/**
 * The parts of Express that the adapter uses. They are written down here and not imported,
 * so the adapter accepts every version, and also an app made by another copy of Express than the one it would find itself.
 */

export type Request = IncomingMessage & {
  /** Path of the router that is working on the request, as the caller wrote it. Empty in the app itself. */
  baseUrl: string
  /** Path inside that router */
  url: string
  params?: Record<string, unknown>
  route?: Route
}

export type Path = string | RegExp | Path[]

/** One function that the app added, or everything behind a path */
export type Layer = {
  handle: AnyFunction
  /** Only on layers that `app.get()` and the others like it made */
  route?: Route
  /** Only on the functions of a route. Undefined when they are for every method. */
  method?: string
  /** What the last request matched. Since router 2.3 `match` returns it instead. */
  path?: string
  params?: Record<string, unknown>
  /** The path as the app wrote it, since router 2.3 */
  rawPath?: Path
  /** One for each path, since Express 5 */
  matchers?: ((path: string) => unknown)[]
  match: (path: string) => boolean | { path: string }
}

export type Route = { path: Path; stack: Layer[]; methods: Record<string, boolean | undefined> }

/** `express.Router()` */
export type Router = AnyFunction & { stack: Layer[]; params: Record<string, AnyFunction[]> }

export type Response = ServerResponse

export type Handler = (request: Request, response: Response, next: Next) => unknown
export type ErrorHandler = (error: unknown, request: Request, response: Response, next: Next) => unknown

export type App = {
  handle: (request: Request, response: Response, done?: Next) => void
  /** Express 5 makes it on first use, with the settings of that moment, and Express 4 throws */
  router?: Router
  /** Express 4 */
  _router?: Router
  lazyrouter?: () => void
  response: object
}

export const isRouter = (handle: AnyFunction): handle is Router =>
  'stack' in handle && Array.isArray(handle.stack) && 'params' in handle

/** An app inside another one is hidden behind a function with this name */
export const isMountedApp = (handle: AnyFunction) => handle.name === 'mounted_app'

/** Missing before the first route, because asking for it earlier would fix the settings of the app */
export const routerOf = (app: App) => ('lazyrouter' in app ? app._router : app.router)

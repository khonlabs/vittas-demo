import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AnyFunction, Next } from '@vittas/sdk'

/**
 * The parts of Express that the adapter uses. They are written down here and not imported,
 * so the adapter accepts every version, and also an app made by another copy of Express than the one it would find itself.
 */

export type Request = IncomingMessage & {
  /** Path of the router that is working on the request, as the caller wrote it. Missing before the first router. */
  baseUrl?: string
  /** Path inside that router */
  url: string
  params?: Params | null
}

/** In Express 5 a wildcard has a list */
export type Params = Record<string, string | string[] | undefined>

/** What Express 4 knows about a parameter. A wildcard has a number for its name. */
export type Key = { name: string | number }

export type Path = string | RegExp | Path[]

/** One function that the app added, or everything behind a path */
export type Layer = {
  handle: AnyFunction
  /** The one that the function had when the app added it. Libraries such as `express-async-errors` change `handle` after that. */
  name: string
  /** Only on layers that `app.get()` and the others like it made */
  route?: Route
  /** Only on the functions of a route. Undefined when they are for every method. */
  method?: string
  /** What the last call of `match` found. Since router 2.3 `match` returns it instead. */
  path?: string
  params?: Params
  /** The path as the app wrote it, since router 2.3 */
  rawPath?: Path
  /** Made from the path, in Express 4 */
  regexp?: RegExp
  /** Its parameters */
  keys?: Key[]
  /** One for each path, since Express 5 */
  matchers?: ((path: string) => unknown)[]
  match: (path: string) => boolean | { path: string; params: Params }
}

export type RouteLayer = Layer & { route: Route }

export type Route = { path: Path; stack: Layer[]; methods: Record<string, boolean | undefined> }

/** `express.Router()` */
export type Router = AnyFunction & { stack: Layer[]; params: Record<string, AnyFunction[]> }

export type Response = ServerResponse

/** What a layer calls its function with, and a router is called with. The last one is ours, and Express does not look at it. */
export type HandlerArguments = [
  request: Request,
  response: Response,
  next: Next,
  end?: (error?: unknown) => void,
]
export type ErrorHandlerArguments = [error: unknown, ...HandlerArguments]

export type App = {
  handle: (request: Request, response: Response, done?: Next) => void
  /** Express 5 makes it on first use, with the settings of that moment, and Express 4 throws */
  router?: Router
  /** Express 4 */
  _router?: Router
  lazyrouter?: () => void
  response: object
}

export const isRouteLayer = (layer: Layer): layer is RouteLayer => layer.route !== undefined

export const isRouter = (handle: AnyFunction): handle is Router =>
  'stack' in handle && Array.isArray(handle.stack) && 'params' in handle

/** An app inside another one is hidden behind a function with this name */
export const isMountedApp = (layer: Layer) => layer.name === 'mounted_app'

/** Missing before the first route, because asking for it earlier would fix the settings of the app */
export const routerOf = (app: App) => ('lazyrouter' in app ? app._router : app.router)

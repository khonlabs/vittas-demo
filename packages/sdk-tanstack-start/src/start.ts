import type { AnyFunction } from '@vittas/sdk'

/**
 * The parts of TanStack Start that the adapter uses. They are written down here and not imported,
 * because most of them are objects that Start makes while it runs and has no types for.
 */

/** What a server function is called and where it is, as the build of Start wrote it down */
export type FunctionMeta = { id: string; name: string; filename: string }

/** Everything that Start hands to one middleware, handler or server function */
export type Input = { next: AnyFunction; serverFnMeta?: FunctionMeta }

/** A function, an object with `parse`, or a Standard Schema */
export type Validator = AnyFunction | { parse: AnyFunction } | StandardSchema
export type StandardSchema = { '~standard': { validate: AnyFunction } }

/** `createMiddleware()` makes these, and `createServerFn()` turns its handler into one more. The options are an object of Start and not of the app. */
export type Middleware = {
  options: { middleware?: Middleware[]; server?: AnyFunction; validator?: Validator }
}

export type StartOptions = { requestMiddleware?: Middleware[]; functionMiddleware?: Middleware[] }

/** What `createStart()` returns in `src/start.ts` */
export type StartInstance = { getOptions: () => StartOptions | Promise<StartOptions> }

/** A handler of a server route, alone or with middleware of its own */
export type RouteHandler = AnyFunction | { handler?: AnyFunction; middleware?: Middleware[] }
export type RouteHandlers = Record<string, RouteHandler | undefined>

export type RouteOptions = {
  beforeLoad?: AnyFunction
  loader?: AnyFunction | { handler: AnyFunction }
  server?: { middleware?: Middleware[]; handlers?: RouteHandlers | ((helpers: unknown) => RouteHandlers) }
}

export type Route = { id: string; fullPath: string; options: RouteOptions }

/** The app makes one for every request */
export type Router = {
  routeTree: object
  routesById: Record<string, Route>
  latestLocation: { pathname: string }
  /** The third one is the route itself. It is missing when the address only starts like one. */
  getMatchedRoutes: (pathname: string) => [routes: Route[], params: Record<string, string>, found?: Route]
  /** What the loaders came to, once they are done */
  _serverResult?: object
  /** There from when the page starts to load until its last part was sent */
  serverSsr?: { onCleanup: (listener: () => void) => void }
}

/** What Start keeps about a request while it runs the route or the server function */
export type StartContext = {
  handlerType: 'router' | 'serverFn'
  startOptions: StartOptions
  getRouter: () => Promise<Router>
}

/** The default export of `src/server.ts` */
export type ServerEntry = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- an app can declare what else its server passes on
  fetch: (request: Request, ...rest: any[]) => Response | Promise<Response>
}

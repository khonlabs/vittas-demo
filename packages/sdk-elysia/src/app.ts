import { type AnyFunction, safely, warn } from '@vittas/sdk'
import { keepConstantAnswers } from './constant-answers'
import { markCheck, type TraceHooks } from './hooks'

/** One function that runs at a point of the lifecycle, with what Elysia notes about it */
export type Hook = { fn: AnyFunction; checksum?: number; subType?: string }

/** Written by the app as a function, a list or both. A parser can also be the name of one that Elysia has, such as `json`. */
export type AnyHook = Hook | AnyFunction | string | { fn: string }
export type Hooks = Record<string, unknown>

export type Schemas = Partial<Record<string, unknown>>

export type Route = {
  method: string
  path: string
  /** A function, or a constant answer */
  handler: unknown
  /** Hooks of the route and of everything around it, next to the other settings of the route */
  hooks: Hooks & { standaloneValidator?: Schemas[]; config?: { mount?: unknown }; websocket?: object }
}

export type Plugin = { name?: string; seed?: unknown; dependencies?: Record<string, Plugin[]> }

type HandleError = (context: ElysiaContext, error: unknown, ...rest: unknown[]) => unknown

/** What Elysia hands to every function of the app */
export type ElysiaContext = { request: Request; error?: unknown; body?: unknown; response?: unknown }

export type Handle = (request: Request, ...rest: unknown[]) => unknown

type Answer = Response | Promise<unknown> | object | undefined

/** Parts of an app that Elysia uses itself and leaves out of its types */
export type App = {
  config: { aot?: boolean; strictPath?: boolean; serve?: { routes?: object } }
  dependencies: Record<string, Plugin[]>
  event: Hooks
  extender: { macro: Record<string, unknown>; higherOrderFunctions: { fn: unknown }[] }
  singleton: { store: Record<string, unknown> }
  router: {
    history: Route[]
    http: Router
    dynamic: Router
    static: Partial<Record<string, Partial<Record<string, number>>>>
    /** Constant answers for Bun, by path and method */
    response: Record<string, Partial<Record<string, Answer>> | Answer>
  }
  /** The app that uses this one as a plugin */
  getParent?: () => App | null
  fetch: Handle
  handleError: HandleError
  add: (method: string, path: string, handler: unknown, hooks?: Hooks, ...rest: unknown[]) => void
  applyMacro: (hooks: Hooks, ...rest: unknown[]) => void
  compile: () => App
  wrap: (wrap: (handle: Handle, request: Request) => Handle) => App
}

type Router = {
  find: (method: string, path: string) => { store: { hooks?: Hooks }; params: Record<string, string> } | null
}

export type Tracer = {
  /** Puts ours around the handler. The route is known once Elysia has added it. */
  handler: (handler: AnyFunction, route: () => Route | undefined) => AnyFunction
  hooks: TraceHooks
  added: (route: Route) => void
  /** Called when the app is complete enough to answer, and again when it has changed */
  ready: () => void
  request: (handle: Handle) => Handle
  error: (error: unknown) => void
}

/** Elysia compiles `fetch` on first use. New versions do that in a getter, older ones start with a function that replaces itself. */
function fetchMaker(app: App): () => Handle {
  for (let owner = Object.getPrototypeOf(app); owner; owner = Object.getPrototypeOf(owner)) {
    const getter = Object.getOwnPropertyDescriptor(owner, 'fetch')?.get
    if (getter) return () => getter.call(app) as Handle
  }
  const { fetch } = app
  return () => fetch
}

/** Every route goes through `add`, including those of groups and of plugins that the app uses */
function traceRoutes(app: App, tracer: Tracer) {
  const add = app.add.bind(app)
  const applyMacro = app.applyMacro.bind(app)
  const seen = new WeakSet<Route>(app.router.history)

  /** The hooks of a route with ours around them */
  function tracedHooks(hooks: Hooks, handler: unknown, routeOf: () => Route | undefined) {
    const traced = { ...hooks, ...tracer.hooks(hooks) }
    // Up to Elysia 1.4.20, a constant answer with all kinds of hooks skips every one of them, so ours must not be the last kind.
    // An app that listens with `.trace()` would find ours among its own.
    const isMarked = typeof handler === 'function' && !app.event.trace && !hooks.trace
    return isMarked ? { ...traced, ...markCheck(traced, routeOf) } : traced
  }

  app.add = (method, path, handler, hooks = {}, ...rest) => {
    const added: { route?: Route } = {}
    const routeOf = () => added.route
    safely(() => Object.assign(app.event, tracer.hooks(app.event)))
    // The app may use its object with hooks for more than one route, so ours go into a copy
    const own = { ...hooks }
    app.applyMacro = (target, ...nested) => {
      if (target !== own) return applyMacro(target, ...nested)
      // Inside `add`, Elysia puts the hooks of macros into those of the route, and may compile the route right after
      applyMacro(hooks)
      for (const key of Object.keys(own)) delete own[key]
      Object.assign(own, safely(() => tracedHooks(hooks, handler, routeOf)) ?? hooks)
    }
    try {
      add(
        method,
        path,
        typeof handler === 'function' ? tracer.handler(handler as AnyFunction, routeOf) : handler,
        own,
        ...rest,
      )
    } finally {
      app.applyMacro = applyMacro
    }
    const { history } = app.router
    const isNew = (route: Route | undefined) => route !== undefined && !seen.has(route)
    // A route that replaces another one takes its place in the list
    const route = isNew(history.at(-1)) ? history.at(-1) : history.find(isNew)
    if (!route) return
    seen.add(route)
    added.route = route
    safely(() => tracer.added(route))
  }
}

/** Our functions around every request. Elysia joins those of plugins into the ones of the app. */
const wrappers = new WeakSet<object>()

function traceRequests(app: App, tracer: Tracer) {
  const compile = app.compile.bind(app)
  const makeFetch = fetchMaker(app)
  const isCompiled = app.config.aot !== false

  const setFetch = (fetch: Handle) => {
    // Elysia leaves out `.wrap()` when it does not compile
    const traced = isCompiled ? fetch : tracer.request(fetch)
    Object.defineProperty(app, 'fetch', { configurable: true, get: () => traced, set: setFetch })
  }
  if (isCompiled) {
    const wrapper = (handle: Handle) => tracer.request(handle)
    wrappers.add(wrapper)
    app.wrap(wrapper)
    keepConstantAnswers(app, tracer.request, (fn) => wrappers.has(fn as object))
  }
  app.compile = () => {
    tracer.ready()
    compile()
    if (!isCompiled) setFetch(app.fetch)
    return app
  }
  Object.defineProperty(app, 'fetch', {
    configurable: true,
    get() {
      tracer.ready()
      setFetch(makeFetch())
      return app.fetch
    },
    set: setFetch,
  })
}

function traceErrors(app: App, tracer: Tracer) {
  const traced =
    (handleError: HandleError): HandleError =>
    (context, error, ...rest) => {
      tracer.error(error)
      return handleError(context, error, ...rest)
    }
  let handleError = traced(app.handleError)
  // Elysia puts another function here when it compiles, while routes that were compiled before keep the one they got
  Object.defineProperty(app, 'handleError', {
    configurable: true,
    enumerable: true,
    get: () => handleError,
    set: (compiled: HandleError) => {
      handleError = traced(compiled)
    },
  })
}

/** What we need of an app. A version of Elysia without one of these keeps its app as it was. */
const isKnown = ({ add, applyMacro, compile, wrap, handleError, router, event, extender }: App) =>
  [add, applyMacro, compile, wrap, handleError].every((method) => typeof method === 'function') &&
  Array.isArray(router?.history) &&
  Array.isArray(extender?.higherOrderFunctions) &&
  typeof event === 'object'

const instrumented = new WeakSet<App>()

/**
 * Puts the functions of the app inside ours. Elysia writes code for every route from what it can read about its functions,
 * and ours show the same source, so the code stays the same as without the SDK.
 * `.trace()` would be the official way, but it changes that code: streams are copied, and some errors become others.
 */
export function instrument(app: App, tracer: Tracer) {
  if (instrumented.has(app)) return
  if (!isKnown(app))
    return warn('This version of Elysia is not known yet. Your app works as usual, without traces.')
  instrumented.add(app)
  traceRoutes(app, tracer)
  traceRequests(app, tracer)
  traceErrors(app, tracer)
}

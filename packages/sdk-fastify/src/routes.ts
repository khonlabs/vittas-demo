import type { AnyFunction } from '@vittas/sdk'
import { nameOfHandler } from './describe'
import { type HookName, HOOKS, type Instance, type Request, type RouteOptions } from './fastify'
import { traceErrorHandler, traceHandler, traceHook } from './functions'

/** What Fastify made of a route when the app started: its functions, bound to the plugin that added it */
type Route = Partial<Record<HookName, AnyFunction[] | null>> & {
  handler: AnyFunction
  errorHandler?: ErrorHandler
  /** Without a url when it answers for unknown routes */
  config?: { url?: string; method?: string | string[] }
  server: Instance
}

/** Each inherits from the next one to ask, and the last is the one of Fastify, which all apps in the process share */
type ErrorHandler = { func: AnyFunction }

/** Fastify binds the error handlers of plugins, which `setErrorHandler` has replaced, but not the one of a route */
const isOfRoute = (handler: ErrorHandler) =>
  Object.getPrototypeOf(handler) !== Object.prototype && !handler.func.name.startsWith('bound ')

type Hooks = Record<HookName, AnyFunction[]>

/** Fastify keeps its own data under symbols that only their description tells apart */
class Internal<T> {
  readonly #description: string
  #key: symbol | undefined

  constructor(description: string) {
    this.#description = description
  }

  of(object: object) {
    this.#key ??= Object.getOwnPropertySymbols(object).find((key) => key.description === this.#description)
    return this.#key && ((object as Record<symbol, unknown>)[this.#key] as T | undefined)
  }
}

const keyOf = (method: unknown, url: string) => `${String(method)} ${url}`

/**
 * Times the functions that belong to one route.
 *
 * The options of a route stay as the app wrote them, because the app and its plugins keep them, compare them, call what is in them
 * and add to them until the app starts. So the functions are replaced in what Fastify made of the route, right before its first request.
 * A version of Fastify that keeps this elsewhere only loses these steps.
 */
export class Routes {
  readonly #route = new Internal<Route>('fastify.context')
  readonly #hooks = new Internal<Hooks>('fastify.hooks')
  readonly #known = new WeakSet<object>()
  /** What the app called the handlers. A plugin such as the one for WebSocket puts a function without a name around each. */
  readonly #names = new Map<string, string>()

  /** The first to see a route when it is added */
  add({ method, url, handler }: RouteOptions) {
    const key = keyOf(method, url)
    const name = nameOfHandler(handler)
    // The same address can lead to several handlers, such as one for each version
    this.#names.set(key, (this.#names.get(key) ?? name) === name ? name : '')
  }

  trace(request: Request) {
    const route = this.#route.of(request)
    if (!route || this.#known.has(route)) return
    this.#known.add(route)
    const { server, config, errorHandler } = route
    const ofPlugins = this.#hooks.of(server)
    if (ofPlugins)
      for (const kind of HOOKS) this.#traceHooks(route[kind], ofPlugins[kind].length, kind, server.prefix)
    if (errorHandler && isOfRoute(errorHandler))
      errorHandler.func = traceErrorHandler(errorHandler.func, server.prefix)
    const { url, method = '' } = config ?? {}
    if (url === undefined) return
    const name = nameOfHandler(route.handler) || this.#names.get(keyOf(method, url)) || ''
    route.handler = traceHandler(route.handler, { method, url, prefix: server.prefix }, name)
  }

  /** The hooks of plugins come first, and `addHook` has replaced those. Fastify goes through this list by position. */
  #traceHooks(hooks: AnyFunction[] | null | undefined, from: number, kind: HookName, prefix: string) {
    // The handler for unknown routes can share a list with a route
    if (!hooks || this.#known.has(hooks)) return
    this.#known.add(hooks)
    for (let position = from; position < hooks.length; position++)
      hooks[position] = traceHook(hooks[position]!, kind, prefix)
  }
}

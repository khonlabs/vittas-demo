import {
  type AnyFunction,
  layerOf,
  nameOf,
  NOTABLE_MS,
  safely,
  type StepOptions,
  traceFunction,
  wrapFunction,
} from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import { startHeldStep } from './held-step'
import { traceMiddleware, tracePassing } from './middleware'
import type { Route, RouteHandler, RouteHandlers, Router } from './start'

const { 'tanstack-start': native } = NATIVE

const traceStep = <F extends AnyFunction>(fn: F, options: StepOptions) =>
  traceFunction(fn, () => startHeldStep(options))

/** Most of these only pass something on, so they are sent when they take time or stop the request */
function traceBeforeLoad(beforeLoad: AnyFunction, id: string) {
  const name = nameOf(beforeLoad, ['beforeLoad'])
  return traceStep(beforeLoad, {
    name: name || `beforeLoad ${id}`,
    layer: layerOf(name || id, 'middleware'),
    native: native.interceptor,
    notableMs: NOTABLE_MS,
  })
}

const traceLoader = (loader: AnyFunction, id: string) =>
  traceStep(loader, {
    name: nameOf(loader, ['loader', 'handler']) || `loader ${id}`,
    layer: 'handler',
    native: native.handler,
  })

function traceRouteHandler(
  handler: RouteHandler | undefined,
  method: string,
  { fullPath }: Route,
): RouteHandler | undefined {
  // Start takes the one for `ANY` then
  if (!handler) return handler
  const trace = (fn: AnyFunction) =>
    tracePassing(fn, {
      name: nameOf(fn, [method, 'handler']) || `${method} ${fullPath}`,
      layer: 'handler',
      native: 'server route',
    })
  if (typeof handler === 'function') return trace(handler)
  traceMiddleware(handler.middleware, 'route')
  return handler.handler ? { ...handler, handler: trace(handler.handler) } : handler
}

const traceHandlers = (handlers: RouteHandlers, route: Route): RouteHandlers =>
  Object.fromEntries(
    Object.entries(handlers).map(([method, handler]) => [method, traceRouteHandler(handler, method, route)]),
  )

/** Start itself writes into the options of a route when it builds the tree. What is inside them belongs to the app, so it gets a copy. */
function traceRoute(route: Route) {
  const { options, id } = route
  const { beforeLoad, loader, server } = options
  if (beforeLoad) options.beforeLoad = traceBeforeLoad(beforeLoad, id)
  if (typeof loader === 'function') options.loader = traceLoader(loader, id)
  else if (loader) options.loader = { ...loader, handler: traceLoader(loader.handler, id) }
  if (!server) return
  traceMiddleware(server.middleware, 'route')
  const { handlers } = server
  if (!handlers) return
  options.server = {
    ...server,
    handlers:
      typeof handlers === 'function'
        ? wrapFunction(handlers, (call) => {
            const made = call()
            return safely(() => traceHandlers(made, route)) ?? made
          })
        : traceHandlers(handlers, route),
  }
}

const traced = new WeakSet<object>()

/** The app makes a router for each request, and all of them share the same routes */
export function traceRoutes({ routeTree, routesById }: Router) {
  if (traced.has(routeTree)) return
  traced.add(routeTree)
  for (const route of Object.values(routesById)) {
    if (traced.has(route)) continue
    traced.add(route)
    safely(() => traceRoute(route))
  }
}

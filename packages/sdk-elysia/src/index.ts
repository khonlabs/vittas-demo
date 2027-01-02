import {
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  noteAnswers,
  offer,
  safely,
  start,
  startAlone,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VittasOptions,
} from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import type { AnyElysia } from 'elysia'
import { type App, type ElysiaContext, instrument, type Route } from './app'
import { rememberSocket, traceCron, traceSocket } from './background'
import { ownName } from './hook-names'
import { hookTracer } from './hooks'
import { currentRequest, RequestTrace, type Role } from './request'
import { findRoute, rootOf } from './routes'
import { wrapInRequest } from './wrap'

export {
  counter,
  flush,
  gauge,
  histogram,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VittasOptions,
}

/** Elysia answers with whatever the handler returns */
const HANDLER: Role = { answers: () => true }

function handlerNative({ method, hooks }: Route) {
  if (method === 'WS') return 'WebSocket upgrade'
  return hooks.config?.mount ? 'mounted app' : NATIVE.elysia.handler
}

/**
 * Sends every step of an Elysia app to Vittas, with its logs and metrics. Put it on the first line, because it sees only the routes that follow.
 *
 * ```ts
 * new Elysia().use(vittas()).get('/', () => 'ok').listen(3000)
 * ```
 */
export function vittas(options?: VittasOptions) {
  startAlone('elysia', options)
  return <Elysia extends AnyElysia>(elysia: Elysia): Elysia => {
    // Without a key nothing is sent, so the app is left as it was
    if (!getRuntime()) return elysia
    safely(noteAnswers)
    const app = elysia as unknown as App
    const hooks = hookTracer(app)

    safely(() =>
      instrument(app, {
        hooks,
        handler: (handler, routeOf) =>
          wrapInRequest(handler, ([argument]) => {
            const context = argument as ElysiaContext
            const request = currentRequest()
            const route = request?.routeOf(routeOf(), rootOf(app) !== app)
            if (!request || !route) return undefined
            if (route.method === 'WS') rememberSocket(context.request, route)
            const name = ownName(handler) ?? request.nameOf(route)
            return request.call(HANDLER, { name, layer: 'handler', native: handlerNative(route) }, context)
          }),
        added: (route) => {
          if (route.method === 'WS') traceSocket(route)
        },
        ready: () =>
          safely(() => {
            Object.assign(app.event, hooks(app.event))
            traceCron(app)
            // By now a plugin that sets up OpenTelemetry for the app has done so
            offer()
          }),
        request:
          (handle) =>
          (request, ...rest) => {
            // An app and a plugin that both use the SDK share the request
            const trace = currentRequest()?.isFor(request)
              ? undefined
              : safely(() => new RequestTrace(request, (from) => findRoute(app, from)))
            return trace ? trace.run(() => handle(request, ...rest)) : handle(request, ...rest)
          },
        error: (error) => safely(() => currentRequest()?.failed(error)),
      }),
    )
    return elysia
  }
}

/** For processes without a web server, such as queue workers. Use it with `traceJob`. */
export const startVittas = (options?: VittasOptions) => start('elysia', options)

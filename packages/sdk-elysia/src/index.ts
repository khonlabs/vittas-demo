import {
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  safely,
  start,
  type StepOptions,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VittasOptions,
} from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import type { AnyElysia } from 'elysia'
import { type App, instrument, type Route, type Tracer } from './app'
import { traceCron, traceSocket } from './background'
import { ownName } from './hook-names'
import { surround, traceHooks } from './hooks'
import { currentRequest, RequestTrace } from './request'
import { findRoute } from './routes'
import { isIterating } from './stream'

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

/** A stream is not turned into bytes at once but part by part, in a step of its own */
const isWhole = (value: unknown) => !isIterating(value)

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
  start('elysia', options)
  return <Elysia extends AnyElysia>(elysia: Elysia): Elysia => {
    // Without a key nothing is sent, so the app is left as it was
    if (!getRuntime()) return elysia
    const app = elysia as unknown as App
    const { trace, traceCheck } = traceHooks(app)

    const tracer: Tracer = {
      handler: (handler, routeOf) =>
        surround(handler, (run, context) => {
          const request = currentRequest()
          const route = routeOf()
          if (!request || !route) return run()
          const step: StepOptions = {
            name: ownName(handler.name) ?? request.nameOf(route),
            layer: 'handler',
            native: handlerNative(route),
          }
          const returned = (value: unknown) => {
            if (isIterating(value)) request.stream(value)
          }
          return request.call({ route, step, returned, answers: isWhole }, run, context)
        }),
      hooks: trace,
      beforeCheck: traceCheck,
      added: (route) => {
        if (route.method === 'WS') traceSocket(route)
      },
      request:
        (handle) =>
        (request, ...rest) => {
          // An app and a plugin that both use the SDK share the request
          const requestTrace = currentRequest()?.isFor(request)
            ? undefined
            : safely(() => new RequestTrace(request, (from) => findRoute(app, from)))
          return requestTrace ? requestTrace.run(() => handle(request, ...rest)) : handle(request, ...rest)
        },
      error: (error) => safely(() => currentRequest()?.failed(error)),
    }
    safely(() => instrument(app, tracer))
    return elysia.onStart(() => safely(() => traceCron(app))) as Elysia
  }
}

/** For processes without a web server, such as queue workers. Use it with `traceJob`. */
export const startVittas = (options?: VittasOptions) => start('elysia', options)

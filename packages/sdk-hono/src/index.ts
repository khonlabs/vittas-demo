import { setImmediate } from 'node:timers'
import {
  type AnyFunction,
  chain,
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  nameOf,
  noteAnswers,
  offer,
  safely,
  start,
  startAlone,
  startStep,
  traceCall,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VittasOptions,
  wrapFunction,
} from '@vittas/sdk'
import type { App, Router } from './hono'
import { currentRequest, RequestTrace } from './request'
import { traceUpgrades } from './upgrades'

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

/** What is measured already. An app and the ones that it makes with `basePath()` share one router. */
const traced = new WeakSet<object>()

/** Whether this is the first time that it gets here */
function isNew(part: object) {
  if (traced.has(part)) return false
  traced.add(part)
  return true
}

/**
 * Times what the router finds. The router stays the same object, because the app can have made it.
 * Routers replace their own `match` with a faster one after the first request, so that one is kept and ours stays in front of it.
 */
function traceRouter(router: Router) {
  let { match } = router
  const matchTimed: Router['match'] = (...args) => {
    const result = match.apply(router, args)
    return safely(() => currentRequest()?.trace(result)) ?? result
  }
  Object.defineProperty(router, 'match', {
    get: () => matchTimed,
    set(latest: Router['match']) {
      match = latest
    },
    configurable: true,
    enumerable: true,
  })
}

/** A handler may forget to turn its data into an answer. `instanceof` does not know every answer on Node.js, where the server has a `Response` of its own. */
const isResponse = (value: unknown): value is Response =>
  Object.prototype.toString.call(value) === '[object Response]'

/** Bun.serve listens to the Promise in a way of its own, so it gets one that ends the request before it settles */
function endWithAnswer<T>(trace: RequestTrace, request: Request, answer: T): T {
  const answered = (value: unknown) => trace.endWith(request, isResponse(value) ? value : undefined) ?? value
  if (!(answer instanceof Promise)) return answered(answer) as T
  return chain(answer, answered, (error) => trace.end(error)) as T
}

const traceFetch =
  (fetch: App['fetch']): App['fetch'] =>
  (request, ...rest) => {
    const handle = () => fetch(request, ...rest)
    const trace = safely(() => {
      traceUpgrades(rest[0])
      return new RequestTrace(request)
    })
    return traceCall(trace, handle, (_, answer) => endWithAnswer(trace!, request, answer))
  }

/** The router does not know the functions given to `onError` and `notFound`. Hono accepts anything there and only fails when it needs it. */
function traceFallback<F extends AnyFunction>(handler: F, native: string): F {
  if (typeof handler !== 'function') return handler
  return wrapFunction(handler, (call) =>
    traceCall(startStep({ name: nameOf(handler) || native, layer: 'middleware', native }), call),
  )
}

function traceApp(app: App) {
  if (!isNew(app)) return
  if (isNew(app.router)) safely(() => traceRouter(app.router))
  const fetch = app.fetch.bind(app)
  const onError = app.onError.bind(app)
  const notFound = app.notFound.bind(app)
  const basePath = app.basePath.bind(app)
  app.fetch = traceFetch(fetch)
  app.onError = (handler) => onError(traceFallback(handler, 'onError handler'))
  app.notFound = (handler) => notFound(traceFallback(handler, 'notFound handler'))
  // This makes another app with the same router, which may be the one that gets the requests.
  // It is a method of the class, so it is not one of the fields that a copy of the app gets.
  Object.defineProperty(app, 'basePath', {
    value: (path: string) => {
      const inner = basePath(path)
      safely(() => traceApp(inner))
      return inner
    },
    configurable: true,
    writable: true,
  })
}

/** Every version of Hono has these, and so do the classes that extend it, such as `OpenAPIHono` */
type HonoApp = { fetch: App['fetch']; router: { match: (method: string, path: string) => unknown } }

/**
 * Sends every step of a Hono app to Vittas, with its logs and metrics. Routes can be added before or after it.
 *
 * ```ts
 * const app = vittas(new Hono())
 * ```
 */
export function vittas<A extends HonoApp>(app: A, options?: VittasOptions): A {
  startAlone('hono', options)
  // An app that sends no traces is left as it was
  if (!getRuntime()) return app
  safely(noteAnswers)
  // An app can set up its own OpenTelemetry right after this, as `app.use(sentry(app))` does, and that one comes first
  setImmediate(offer)
  safely(() => traceApp(app as unknown as App))
  return app
}

/** For processes without a web server, such as queue workers. Use it with `traceJob`. */
export const startVittas = (options?: VittasOptions) => start('hono', options)

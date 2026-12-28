import {
  type AnyFunction,
  chain,
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  safely,
  start,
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

/** Asks the router of the app, whichever one it is, and times what it finds */
const traceRouter = <R extends Router>(router: R): R =>
  new Proxy(router, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key)
      if (typeof value !== 'function') return value
      if (key !== 'match') return value.bind(target)
      return (...args: Parameters<Router['match']>) => {
        const result = target.match(...args)
        return safely(() => currentRequest()?.trace(result)) ?? result
      }
    },
  })

/** A handler may forget to turn its data into an answer. `instanceof` does not know every answer on Node.js, where the server has a `Response` of its own. */
const isResponse = (value: unknown): value is Response =>
  Object.prototype.toString.call(value) === '[object Response]'

/** Bun.serve listens to the Promise in a way of its own, so it gets one that ends the request before it settles */
function endWithAnswer<T>(requestTrace: RequestTrace, answer: T): T {
  const answered = (value: unknown) => {
    if (isResponse(value)) requestTrace.response = value
    requestTrace.end()
    return value
  }
  if (!(answer instanceof Promise)) return answered(answer) as T
  return chain(answer, answered, (error) => requestTrace.end(error)) as T
}

const traceFetch =
  (fetch: App['fetch']): App['fetch'] =>
  (request, ...rest) => {
    const handle = () => fetch(request, ...rest)
    const requestTrace = safely(() => new RequestTrace(request))
    return traceCall(requestTrace, handle, endWithAnswer)
  }

/** The router does not know the functions given to `onError` and `notFound` */
const traceFallback = <F extends AnyFunction>(handler: F, native: string) =>
  wrapFunction(handler, (call) =>
    traceCall(startStep({ name: handler.name || native, layer: 'middleware', native }), call),
  )

const tracedRouters = new WeakSet<Router>()

function traceApp(app: App) {
  if (!tracedRouters.has(app.router)) {
    app.router = traceRouter(app.router)
    tracedRouters.add(app.router)
  }
  const fetch = app.fetch.bind(app)
  const onError = app.onError.bind(app)
  const notFound = app.notFound.bind(app)
  const basePath = app.basePath.bind(app)
  app.fetch = traceFetch(fetch)
  app.onError = (handler) => onError(traceFallback(handler, 'onError handler'))
  app.notFound = (handler) => notFound(traceFallback(handler, 'notFound handler'))
  // This makes another app with the same router, which may be the one that gets the requests
  app.basePath = (path) => {
    const inner = basePath(path)
    safely(() => traceApp(inner))
    return inner
  }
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
  start('hono', options)
  // An app that sends no traces is left as it was
  if (getRuntime()) safely(() => traceApp(app as unknown as App))
  return app
}

/** For processes without a web server, such as queue workers. Use it with `traceJob`. */
export const startVittas = (options?: VittasOptions) => start('hono', options)

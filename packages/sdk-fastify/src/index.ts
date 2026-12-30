import {
  type AnyFunction,
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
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
import {
  addOwnHook,
  type Done,
  type HookName,
  type Instance,
  isRequestHook,
  type Reply,
  type Request,
  type RouteOptions,
} from './fastify'
import { traceErrorHandler, traceHook, traceNotFoundHandler, traceView } from './functions'
import { follow, stateOf, WORK } from './request'
import { Routes } from './routes'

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

/** These run before the hooks of the app, so they see where one kind of work ends and the next begins */
function addOwnHooks(app: Instance) {
  const routes = new Routes()
  app.addHook('onRoute', (options: RouteOptions) => safely(() => routes.add(options)))
  const observe = (name: HookName, look: (request: Request, reply: Reply) => void) =>
    addOwnHook(app, name, function vittas(request: Request, reply: Reply, ...rest: unknown[]) {
      safely(() => look(request, reply))
      ;(rest.at(-1) as Done)()
    })

  observe('onRequest', (request, reply) => {
    routes.trace(request)
    follow(request, reply)
  })
  observe('preParsing', (request) => stateOf(request)?.next(WORK.parse))
  observe('preValidation', (request) => stateOf(request)?.next(WORK.validate))
  observe('preHandler', (request) => {
    // `reply.callNotFound()` goes on with another route from here
    routes.trace(request)
    stateOf(request)?.next(WORK.handle)
  })
}

/** Fastify says itself what is wrong with anything that is not a function */
function traced<T>(value: T, trace: (fn: AnyFunction) => AnyFunction): T {
  if (typeof value !== 'function') return value
  return (safely(() => trace(value as unknown as AnyFunction)) as T | undefined) ?? value
}

/** Plugins inherit these methods from the app */
function traceApp(app: Instance) {
  const { addHook, setErrorHandler, setNotFoundHandler, decorateReply } = app
  addOwnHooks(app)
  // Libraries that are set up before the app starts come first, such as the OpenTelemetry of the app itself
  app.addHook('onReady', (done: () => void) => {
    offer()
    done()
  })

  app.addHook = function (name, hook) {
    return addHook.call(
      this,
      name,
      isRequestHook(name) ? traced(hook, (fn) => traceHook(fn, name, this.prefix)) : hook,
    )
  }
  app.setErrorHandler = function (handler) {
    return setErrorHandler.call(
      this,
      traced(handler, (fn) => traceErrorHandler(fn, this.prefix)),
    )
  }
  app.setNotFoundHandler = function (options, handler) {
    // Fastify reads the options only when the app starts, so the hooks in them are timed as those of a route are
    const trace = (fn: AnyFunction) => traceNotFoundHandler(fn, this.prefix)
    return setNotFoundHandler.call(this, traced(options, trace), traced(handler, trace))
  }
  app.decorateReply = function (name, value, ...rest) {
    const isView = name === 'view' || name === 'viewAsync'
    return decorateReply.call(this, name, isView ? traced(value, traceView) : value, ...rest)
  }
}

/** Apps that are timed already, because a second time would add every hook again */
const known = new WeakSet<object>()

/** Every version of Fastify has these */
type FastifyApp = { [Method in Exclude<keyof Instance, 'prefix'>]: AnyFunction }

/**
 * Sends every step of a Fastify app to Vittas, with its logs and metrics.
 * Call it right after `fastify()`, because Fastify does not show what was added before.
 *
 * ```ts
 * const app = vittas(fastify())
 * ```
 */
export function vittas<A extends FastifyApp>(app: A, options?: VittasOptions): A {
  startAlone('fastify', options)
  // An app that sends no traces is left as it was
  if (getRuntime() && !known.has(app)) {
    known.add(app)
    safely(() => traceApp(app as unknown as Instance))
  }
  return app
}

/** For processes without a web server, such as queue workers. Use it with `traceJob`. */
export const startVittas = (options?: VittasOptions) => start('fastify', options)

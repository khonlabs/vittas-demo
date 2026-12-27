import {
  type AnyFunction,
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  safely,
  setRoute,
  start,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VitthasOptions,
} from '@vitthas/sdk'
import {
  type Done,
  type Instance,
  isRequestHook,
  type Reply,
  type Request,
  type RouteOptions,
} from './fastify'
import {
  traceErrorHandler,
  traceHook,
  traceHooksIn,
  traceNotFoundHandler,
  traceRoute,
  traceView,
} from './functions'
import { follow, stateOf, WORK } from './request'

export {
  counter,
  flush,
  gauge,
  histogram,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VitthasOptions,
}

/** These run before the hooks of the app, so they see where one kind of work ends and the next begins */
function addOwnHooks(app: Instance) {
  const observe = (name: string, look: (request: Request, reply: Reply, value: unknown) => void) =>
    app.addHook(name, function vitthas(request: Request, reply: Reply, ...rest: [unknown, Done] | [Done]) {
      safely(() => look(request, reply, rest[0]))
      ;(rest.at(-1) as Done)()
    })

  observe('onRequest', (request, reply) => {
    follow(request, reply)
    const { url } = request.routeOptions
    if (url) setRoute(url)
  })
  observe('preParsing', (request) => stateOf(request)?.next(WORK.parse))
  observe('preValidation', (request) => stateOf(request)?.next(WORK.validate))
  observe('preHandler', (request) => stateOf(request)?.next(WORK.handle))
  observe('preSerialization', (request) => {
    stateOf(request)?.answered()
    stateOf(request)?.next(WORK.write)
  })
  observe('onSend', (request) => {
    stateOf(request)?.answered()
    stateOf(request)?.next(WORK.write)
  })
  observe('onError', (request, _, error) => stateOf(request)?.failed(error))
}

const isFunction = (value: unknown): value is AnyFunction => typeof value === 'function'

/** Plugins inherit these methods from the app. Fastify says itself what is wrong with anything that is not a function. */
function traceApp(app: Instance) {
  const { addHook, setErrorHandler, setNotFoundHandler, decorateReply } = app
  addOwnHooks(app)
  app.addHook('onRoute', (options: RouteOptions) => safely(() => traceRoute(options)))

  app.addHook = function (name, hook) {
    return addHook.call(this, name, isFunction(hook) ? traceAdded(name, hook, this.prefix) : hook)
  }
  app.setErrorHandler = function (handler) {
    return setErrorHandler.call(this, isFunction(handler) ? traceErrorHandler(handler, this.prefix) : handler)
  }
  app.setNotFoundHandler = function (options, handler) {
    if (isFunction(options)) return setNotFoundHandler.call(this, traceNotFoundHandler(options, this.prefix))
    if (options) traceHooksIn(options, this.prefix)
    return setNotFoundHandler.call(this, options, handler && traceNotFoundHandler(handler, this.prefix))
  }
  app.decorateReply = function (name, value, ...rest) {
    const isView = name === 'view' || name === 'viewAsync'
    return decorateReply.call(this, name, isView && isFunction(value) ? traceView(value) : value, ...rest)
  }
}

function traceAdded(name: string, hook: AnyFunction, prefix: string): AnyFunction {
  if (isRequestHook(name)) return traceHook(hook, name, prefix)
  if (name !== 'onRoute') return hook
  // A plugin may add its own hooks to every route, such as a rate limit. One that replaces the handler still calls the one it found.
  return function (this: unknown, options: RouteOptions) {
    const result: unknown = hook.call(this, options)
    safely(() => traceHooksIn(options))
    return result
  }
}

/** Every version of Fastify has these */
type FastifyApp = { [Method in Exclude<keyof Instance, 'prefix'>]: AnyFunction }

/**
 * Sends every step of a Fastify app to Vitthas, with its logs and metrics.
 * Call it right after `fastify()`, because Fastify does not show what was added before.
 *
 * ```ts
 * const app = vitthas(fastify())
 * ```
 */
export function vitthas<A extends FastifyApp>(app: A, options?: VitthasOptions): A {
  start('fastify', options)
  // An app that sends no traces is left as it was
  if (getRuntime()) safely(() => traceApp(app as unknown as Instance))
  return app
}

/** For processes without a web server, such as queue workers. Use it with `traceJob`. */
export const startVitthas = (options?: VitthasOptions) => start('fastify', options)

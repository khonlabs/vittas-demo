import {
  addStep,
  NOTABLE_MS,
  safely,
  startStep,
  type StepOptions,
  SurroundingStep,
  traceFunction,
  wrapFunction,
} from '@vittas/sdk'
import { describeHandler, describeInRouter, describeMiddleware, moduleOf } from './describe'
import { type App, type Context, type Layer, type Middleware, type Next, type Router, routerOf } from './koa'
import type { RequestState } from './request'
import { AppRouters, routersOf } from './routes'
import { follow, stateOf } from './states'
import { timedList } from './timed-list'

/** An app can join its functions in its own way, with a `next` that takes something or has fields */
function timeNext(own: SurroundingStep, next: Next): Next {
  if (Object.keys(next).length) return wrapFunction(next, (call) => own.next(call))
  return (...given) => own.next(given.length ? () => next(...given) : next)
}

/** Middleware works before and after `next()`, and the functions behind it run in between */
const time = (
  middleware: Middleware,
  start: (context: Context, state: RequestState) => { options: StepOptions; whenRouter?: StepOptions },
) =>
  addStep(middleware, (args) => {
    const [context, next] = args
    // An app that is mounted in one without the SDK gets a request that nobody follows yet
    const state = stateOf(context) ?? follow(context)
    const { options, whenRouter } = start(context, state)
    const step = startStep(options)
    if (!step) return undefined
    const own = new SurroundingStep(options, step, {
      onFail: (end, error) => state.fail(end, error),
      isFromBehind: (error) => state.hasFailedWith(error),
    })
    state.whenRouter = whenRouter && (() => own.describe(whenRouter))
    if (typeof next === 'function') args[1] = timeNext(own, next)
    return own
  })

/** Libraries for templates add `render` to the context, some of them only during the request. What a getter gives can be another one each time. */
function traceRender(context: Context) {
  if (!('render' in context)) return
  const own = Reflect.getOwnPropertyDescriptor(context, 'render')
  const render: unknown = (own ?? Reflect.getOwnPropertyDescriptor(context.app.context, 'render'))?.value
  if (typeof render !== 'function') return
  const value = traceFunction(render as NonNullable<Context['render']>, () =>
    startStep({ name: 'render view', layer: 'request', native: 'ctx.render()', notableMs: NOTABLE_MS }),
  )
  Reflect.defineProperty(context, 'render', {
    value,
    configurable: true,
    enumerable: own?.enumerable ?? false,
    writable: true,
  })
}

/** The functions that the app has added with `app.use()`. A router has no step of its own, because the functions in it have. */
function timeAll(app: App, added: Middleware[]) {
  const routers = new AppRouters(added)
  routersOf.set(app, routers)
  const timeAdded = (middleware: Middleware) => {
    if (routerOf(middleware)) return middleware
    const options = describeMiddleware(middleware)
    const handler = describeHandler(middleware, 'handler')
    return time(middleware, (context, state) => {
      state.startIn(routers)
      // The last one answers when the app has no router. It can still turn out to have one inside.
      const isHandler = added.at(-1) === middleware && options.name !== 'mount' && routers.isEmpty
      if (!isHandler) return { options }
      traceRender(context)
      return { options: handler, whenRouter: options }
    })
  }
  return timedList(added, (middleware) => safely(() => timeAdded(middleware)) ?? middleware)
}

export function timeApp(app: App) {
  let added = timeAll(app, app.middleware)
  // An app can also give itself another list, such as one without some of its functions
  Object.defineProperty(app, 'middleware', {
    get: () => added,
    set(latest: Middleware[]) {
      if (latest !== added) added = Array.isArray(latest) ? timeAll(app, latest) : latest
    },
    configurable: true,
    enumerable: true,
  })
}

function timeInRouter(middleware: Middleware, layer: Layer, { opts }: Router) {
  const attributes = moduleOf(opts)
  const isRoute = layer.methods.length > 0
  const options = { ...describeInRouter(middleware, opts), attributes }
  return time(middleware, (context, state) => {
    putBack?.()
    const route = isRoute ? state.reach(layer) : undefined
    // The last function of a route answers. Everything else in a route or in front of it works like middleware.
    if (!isRoute || layer.stack.at(-1) !== middleware) return { options }
    traceRender(context)
    return { options: { ...describeHandler(middleware, `${context.method} ${route}`), attributes } }
  })
}

const timedIn = new WeakMap<Layer, WeakMap<Middleware, Middleware>>()

function timedFunctions(layer: Layer, router: Router) {
  const timed = timedIn.get(layer) ?? new WeakMap<Middleware, Middleware>()
  timedIn.set(layer, timed)
  return layer.stack.map((middleware) => {
    const known = timed.get(middleware)
    if (known) return known
    const added = safely(() => timeInRouter(middleware, layer, router)) ?? middleware
    timed.set(middleware, added)
    return added
  })
}

let putBack: (() => void) | undefined

/**
 * A router that has found what matches joins those functions and calls the first one, all at once.
 * They are timed for just that long, so the app finds only its own functions in the router.
 */
export function timeRouter(router: Router, matched: Layer[]) {
  putBack?.()
  // Since 16 a router also calls functions for all paths that did not match, such as below a prefix with a parameter
  const missed = router.stack.filter((layer) => layer.pathless && !matched.includes(layer))
  const layers = missed.length ? [...matched, ...missed] : matched
  const stacks = layers.map(({ stack }) => stack)
  for (const layer of layers) Reflect.set(layer, 'stack', timedFunctions(layer, router))
  putBack = () => {
    putBack = undefined
    for (const [index, layer] of layers.entries()) Reflect.set(layer, 'stack', stacks[index])
  }
}

import {
  failWithResponse,
  NOTABLE_MS,
  replaceMethods,
  safely,
  startStep,
  type StepOptions,
  SurroundingStep,
  traceCall,
  wrapFunction,
} from '@vitthas/sdk'
import { describeInRouter, describeMiddleware } from './describe'
import { type App, type Context, type Layer, type Middleware, type Router, routerOf } from './koa'
import { stateOf } from './request'

type Description = StepOptions & { route?: Layer }

/** Middleware works before and after `next()`, and the functions behind it run in between */
const trace = (middleware: Middleware, describe: (context: Context) => Description | undefined) =>
  wrapFunction(middleware, (call, [context, next]) => {
    const description = safely(() => stateOf(context) && describe(context))
    const step = description && startStep(description)
    if (!step) return call()
    const own = new SurroundingStep(description, step, {
      onFail: (end) => failWithResponse(context.res, end),
    })
    const passOn = () => {
      stateOf(context)?.pass(description.route)
      return own.next(next)
    }
    return traceCall(own, () => call([context, passOn]))
  })

/** Libraries for templates add this function to the context, some of them only during the request */
function traceRender(context: Context) {
  if (typeof context.render !== 'function') return
  replaceMethods(context, (name, render) =>
    name === 'render'
      ? wrapFunction(render, (call) =>
          traceCall(
            startStep({
              name: 'render view',
              layer: 'request',
              native: 'ctx.render()',
              notableMs: NOTABLE_MS,
            }),
            call,
          ),
        )
      : undefined,
  )
}

const traceInRouter = (middleware: Middleware) =>
  trace(middleware, (context) => {
    const route = stateOf(context)?.routeOf(middleware)
    if (route) traceRender(context)
    return { ...describeInRouter(middleware, context, route), route }
  })

/** How many entries of a router have been looked at. A router can get more of them at any time. */
const prepared = new WeakMap<Router, number>()

function prepare(router: Router) {
  const { stack } = router
  if (prepared.get(router) === stack.length) return
  prepared.set(router, stack.length)
  for (const { stack: functions } of stack)
    for (const [position, middleware] of functions.entries()) functions[position] = traceInRouter(middleware)
}

/** What `app.use()` got. A router is no step of its own, because the functions in it are. */
export function traceMiddleware(app: App, middleware: Middleware): Middleware {
  const router = routerOf(middleware)
  if (router)
    return wrapFunction(middleware, (call) => {
      safely(() => prepare(router))
      return call()
    })
  const isLast = () => !app.middleware.some(routerOf) && app.middleware.at(-1) === traced
  const traced: Middleware = trace(middleware, (context) => {
    const isHandler = isLast()
    if (isHandler) traceRender(context)
    return describeMiddleware(middleware, isHandler)
  })
  return traced
}

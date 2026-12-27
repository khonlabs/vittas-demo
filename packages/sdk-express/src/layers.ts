import {
  type AnyFunction,
  failWithResponse,
  type Next,
  now,
  originalOf,
  replaceMethods,
  safely,
  startStep,
  type Step,
  traceMiddleware,
  wrapFunction,
} from '@vitthas/sdk'
import { describeErrorHandler, describeFunction, describeParam } from './describe'
import {
  type ErrorHandler,
  type Handler,
  isMountedApp,
  isRouter,
  type Layer,
  type Request,
  type Response,
  type Route,
  type Router,
} from './express'
import { stateOf } from './request'

/** The methods of a layer that call its function, in Express 5 and in Express 4 */
const RUNS = ['handleRequest', 'handleError', 'handle_request', 'handle_error']

/** Express 4 adds these itself */
const BUILT_IN = ['query', 'expressInit']

const endOf = (step: Step | undefined, response: Response) => (error?: unknown) => {
  if (error === undefined) return step?.end()
  const endedAt = now()
  failWithResponse(response, (answeredWith) => step?.end(error, endedAt, answeredWith))
}

/** Express 4 does not wait for a Promise. An error in it reaches no error handler and often ends the process, so it cannot wait either. */
function endWhenRejected(step: Step | undefined, result: unknown) {
  if (!(result instanceof Promise)) return result
  return result.catch((error: unknown) => {
    step?.end(error)
    throw error
  })
}

const traceFunction = (layer: Layer) =>
  wrapFunction(originalOf(layer.handle) as Handler, (call, [request, response, next]) => {
    const step = safely(() => {
      const state = stateOf(request)
      state?.reach(layer.handle.name)
      return state && startStep(describeFunction(layer, request, state))
    })
    const run = (leave: Next) => call([request, response, leave])
    return traceMiddleware(
      step,
      response,
      next,
      'handle_request' in layer ? (leave) => endWhenRejected(step, run(leave)) : run,
      endOf(step, response),
    )
  })

const traceErrorHandler = (layer: Layer) =>
  wrapFunction(originalOf(layer.handle) as ErrorHandler, (call, [error, request, response, next]) => {
    const step = safely(() => {
      const state = stateOf(request)
      return state && startStep(describeErrorHandler(layer, state))
    })
    const end = endOf(step, response)
    return traceMiddleware(
      step,
      response,
      next,
      (leave) => call([error, request, response, leave]),
      // An error that it passes on is not its own
      (raised) => end(raised === error ? undefined : raised),
    )
  })

const traceParam = (callback: AnyFunction, param: string) =>
  wrapFunction(callback, (call, [request, response, next, ...rest]) => {
    const step = safely(() => {
      const state = stateOf(request)
      return state && startStep(describeParam(param, state))
    })
    return traceMiddleware(
      step,
      response,
      next,
      (leave) => call([request, response, leave, ...rest]),
      endOf(step, response),
    )
  })

/** The functions given to `app.param()` belong to a router and not to a layer. More of them can be added at any time. */
export function traceParams({ params }: Router) {
  for (const [param, callbacks] of Object.entries(params))
    for (const [position, callback] of callbacks.entries()) callbacks[position] = traceParam(callback, param)
}

/** Only follows the request in and out. What is behind it has steps of its own. */
const traceEntrance = (layer: Layer, enter: (request: Request) => (() => void) | undefined) =>
  wrapFunction(originalOf(layer.handle) as Handler, (call, [request, response, next]) => {
    const leave = safely(() => enter(request))
    return call([
      request,
      response,
      (...signal) => {
        // An error keeps its place, because that is where the request ended
        if (!signal[0] || signal[0] === 'router') leave?.()
        return next(...signal)
      },
    ])
  })

function traceRouter(layer: Layer) {
  const router = layer.handle
  return traceEntrance(layer, (request) => {
    if (isRouter(router)) prepare(router)
    return stateOf(request)?.enterRouter(layer)
  })
}

const traceRoute = (layer: Layer & { route: Route }) =>
  traceEntrance(layer, (request) => stateOf(request)?.enterRoute(layer))

const seen = new WeakSet<Layer>()

function traceLayer(layer: Layer) {
  if (seen.has(layer)) return
  seen.add(layer)
  const { handle, route } = layer
  if (route) layer.handle = traceRoute(layer as Layer & { route: Route })
  else if (isRouter(handle) || isMountedApp(handle)) layer.handle = traceRouter(layer)
  else if (!BUILT_IN.includes(handle.name))
    layer.handle = handle.length > 3 ? traceErrorHandler(layer) : traceFunction(layer)
}

const prepared = new WeakSet<object>()

/**
 * Every router keeps its functions in layers of the same class, wherever and whenever the app made that router.
 * A layer is changed right before its function runs for the first time, so nothing has to be added in a certain order.
 */
export function prepare(router: Router) {
  traceParams(router)
  const [layer] = router.stack
  if (!layer) return
  const kind = Object.getPrototypeOf(layer) as object
  if (prepared.has(kind)) return
  prepared.add(kind)
  replaceMethods(kind, (name, run) =>
    RUNS.includes(name)
      ? wrapFunction(run, (call, _, self) => {
          safely(() => traceLayer(self as Layer))
          return call()
        })
      : undefined,
  )
}

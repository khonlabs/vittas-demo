import {
  type AnyFunction,
  CALLER_LEFT,
  chain,
  contexts,
  endWithNext,
  failWithResponse,
  now,
  safely,
  saysCallerLeft,
  startStep,
  type Step,
  traceMiddleware,
  wrapFunction,
} from '@vittas/sdk'
import { describeErrorHandler, describeFunction, describeParam, factsOf } from './describe'
import {
  type ErrorHandlerArguments,
  type HandlerArguments,
  isMountedApp,
  isRouteLayer,
  isRouter,
  type Layer,
  type Response,
  type Router,
} from './express'
import { stateOf } from './request'

/** Express 4 adds these itself */
const BUILT_IN = ['query', 'expressInit']

/** Whether an error is a failure depends on what the app answers, so a step that failed waits for that */
const endOf = (step: Step, response: Response) => (error?: unknown) => {
  if (error === undefined) return step.end()
  const endedAt = now()
  safely(() => {
    const status = saysCallerLeft(response, error) ? CALLER_LEFT : undefined
    failWithResponse(response, (answeredWith) => step.end(error, endedAt, status ?? answeredWith))
  })
}

type Started = { step: Step; end: (error?: unknown) => void }

/** Runs right before a method of Express. What it puts in `args` is what the method gets, and the step that it starts is around the call. */
type Before = (args: never, self: never) => Started | undefined

function beforeFunction(args: HandlerArguments, layer: Layer) {
  const [request, response, next] = args
  const state = stateOf(request)
  if (!state) return undefined
  state.enter(layer)
  if (isRouteLayer(layer)) {
    args[2] = state.enterRoute(layer, next)
    return undefined
  }
  const { handle, name } = layer
  // Express passes over a function with more parameters, because it is for errors
  if (handle.length > 3 || isMountedApp(layer) || BUILT_IN.includes(name)) return undefined
  if (isRouter(handle)) {
    prepare(handle)
    return undefined
  }
  const goOn = state.run(name)
  const step = startStep(describeFunction(layer, request, state))
  if (!step) return undefined
  const end = endOf(step, response)
  args[2] = endWithNext(step, response, next, (error) => {
    goOn()
    end(error)
  })
  return { step, end }
}

function beforeErrorHandler(args: ErrorHandlerArguments, layer: Layer) {
  const [error, request, response, next] = args
  const state = stateOf(request)
  if (!state) return undefined
  state.enter(layer)
  state.fail(error)
  const goOn = state.run(layer.name)
  // Express passes over the others
  if (layer.handle.length !== 4) return undefined
  const step = startStep(describeErrorHandler(layer, state))
  if (!step) return undefined
  const end = endOf(step, response)
  args[3] = endWithNext(step, response, next, (raised) => {
    goOn()
    // An error that it passes on is not its own
    end(raised === error ? undefined : raised)
  })
  return { step, end }
}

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
      step && endOf(step, response),
    )
  })

/** The functions given to `app.param()` belong to a router and not to a layer. More of them can be added at any time. */
function traceParams({ params }: Router) {
  for (const param in params) {
    const callbacks = params[param]!
    for (const [position, callback] of callbacks.entries()) callbacks[position] = traceParam(callback, param)
  }
}

function beforeRouter(args: HandlerArguments, router: Router) {
  const [request, , done] = args
  const state = stateOf(request)
  if (!state || typeof done !== 'function') return undefined
  prepare(router)
  traceParams(router)
  args[2] = state.enterRouter(router, done)
  return undefined
}

/**
 * Express 4 does not wait for a Promise, and does not say that there was one. So its method gets a layer that only differs in the function,
 * which calls the one of the app and hears when it fails. Express does nothing about the failure, as without the SDK.
 * Only the Promise of an `async` function is certainly new. Someone may have handled the failure of any other one, and it would count as not handled again.
 */
function hearRejection(layer: Layer, end: Started['end']): Layer {
  const { handle } = layer
  if (!factsOf(layer).isAsync) return layer
  // An app can have changed the method of Express to wait for the Promise, so it gets one
  const run = (...args: unknown[]) =>
    chain(Reflect.apply(handle, undefined, args) as Promise<unknown>, (value) => value, end)
  // Express looks at the number of parameters
  Object.defineProperty(run, 'length', { value: handle.length })
  return Object.create(layer, { handle: { value: run } }) as Layer
}

/** It is one line in the stack of an error, where a function that looks like the one of Express would be three */
const runBefore = (method: AnyFunction, before: Before, waitsForPromises = true) =>
  function (this: never, ...args: unknown[]) {
    const started = safely(() => before(args as never, this))
    if (!started) return Reflect.apply(method, this, args)
    const self = waitsForPromises ? this : hearRejection(this, started.end)
    const around = contexts.enter(started.step.context)
    try {
      return Reflect.apply(method, self, args)
    } finally {
      contexts.enter(around)
    }
  }

type Method = [name: string, before: Before, waitsForPromises?: boolean]

const ROUTER_METHODS: Method[] = [['handle', beforeRouter]]

/** The methods that call the function of a layer, in Express 5 and in Express 4 */
const LAYER_METHODS: Method[] = [
  ['handleRequest', beforeFunction],
  ['handleError', beforeErrorHandler],
  ['handle_request', beforeFunction, false],
  ['handle_error', beforeErrorHandler, false],
]

const prepared = new WeakSet<object>()

/** Express 5 puts an object of its own between a router and its class */
function classWith(method: string, instance: object) {
  let kind = Object.getPrototypeOf(instance) as object | null
  while (kind && !Object.hasOwn(kind, method)) kind = Object.getPrototypeOf(kind) as object | null
  return kind as Record<string, AnyFunction> | null
}

/** Only the methods of the class are replaced, so the app finds its own functions wherever it looks for them */
function prepareClass(instance: object, methods: Method[]) {
  for (const [name, before, waitsForPromises] of methods) {
    const kind = classWith(name, instance)
    const method = kind?.[name]
    if (!kind || !method || prepared.has(method)) continue
    const replacement = runBefore(method, before, waitsForPromises)
    prepared.add(replacement)
    kind[name] = replacement
  }
}

/**
 * Every router has the same class, and keeps its functions in layers of the same class, wherever and whenever the app made it.
 * So nothing has to be added in a certain order, and routers that the app calls itself are seen too.
 */
export function prepare(router: Router) {
  if (prepared.has(router)) return
  prepareClass(router, ROUTER_METHODS)
  const [layer] = router.stack
  if (!layer) return
  prepareClass(layer, LAYER_METHODS)
  prepared.add(router)
}

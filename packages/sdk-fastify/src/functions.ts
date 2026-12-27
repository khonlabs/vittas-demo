import {
  type AnyFunction,
  endWhenSettled,
  NOTABLE_MS,
  safely,
  type StepOptions,
  traceMiddleware,
  wrapFunction,
} from '@vitthas/sdk'
import { describeFallback, describeHandler, describeHook } from './describe'
import { type Done, type HookName, HOOKS, type Reply, type Request, type RouteOptions } from './fastify'
import { stateOf } from './request'

/** Fastify adds this to the HEAD route that it makes for every GET route */
const BUILT_IN = ['headRouteOnSendHandler']

type Call = {
  request: Request
  reply: Reply
  /** Only hooks have one */
  done?: Done
  /** An error that was there before belongs to another function */
  oldError?: unknown
}

/** A function is done when it calls back, when its Promise settles or when it answers, whichever comes first */
function trace(
  { request, reply, done = () => {}, oldError }: Call,
  describe: () => StepOptions,
  run: (done: Done) => unknown,
) {
  const state = stateOf(request)
  const step = state && safely(() => state.start(describe()))
  if (!step) return run(done)
  const end = (error?: unknown) => safely(() => state.end(step, error === oldError ? undefined : error))
  return traceMiddleware(
    step,
    reply.raw,
    done,
    (leave) => {
      const result = run(leave)
      return result instanceof Promise ? endWhenSettled(step, result, end) : result
    },
    end,
  )
}

export function traceHook(hook: AnyFunction, kind: HookName, prefix?: string) {
  if (BUILT_IN.includes(hook.name)) return hook
  const description = describeHook(hook, kind, prefix)
  return wrapFunction(hook, (call, args) => {
    const [request, reply] = args
    return trace(
      { request, reply, done: args.at(-1) },
      () => description,
      (leave) => call([...args.slice(0, -1), leave]),
    )
  })
}

/** A plugin for WebSocket calls the handler of its routes with a socket in place of the request, which has no trace */
const traceHandler = (handler: AnyFunction, prefix?: string) =>
  wrapFunction(handler, (call, [request, reply]) =>
    trace(
      { request, reply },
      () => describeHandler(handler, request, prefix),
      () => call(),
    ),
  )

export const traceErrorHandler = (handler: AnyFunction, prefix?: string) =>
  wrapFunction(handler, (call, [error, request, reply]) =>
    trace(
      { request, reply, oldError: error },
      () => describeFallback(handler, 'error handler', prefix),
      () => call(),
    ),
  )

export const traceNotFoundHandler = (handler: AnyFunction, prefix?: string) =>
  wrapFunction(handler, (call, [request, reply]) =>
    trace(
      { request, reply },
      () => describeFallback(handler, 'not found handler', prefix),
      () => call(),
    ),
  )

/** Hooks can be given with the route or the handler for unknown routes, one or a list of them */
export function traceHooksIn(options: Partial<RouteOptions>, prefix = options.prefix) {
  for (const kind of HOOKS) {
    const own = options[kind]
    if (Array.isArray(own))
      options[kind] = own.map((hook) => (typeof hook === 'function' ? traceHook(hook, kind, prefix) : hook))
    else if (typeof own === 'function') options[kind] = traceHook(own, kind, prefix)
  }
}

export function traceRoute(options: RouteOptions) {
  traceHooksIn(options)
  if (typeof options.handler === 'function') options.handler = traceHandler(options.handler, options.prefix)
  if (typeof options.errorHandler === 'function')
    options.errorHandler = traceErrorHandler(options.errorHandler, options.prefix)
}

/** `reply.view()` returns before the template is done, and then answers with it */
export const traceView = (view: AnyFunction) =>
  wrapFunction(view, (call, _, reply) => {
    const state = stateOf((reply as Reply).request)
    const step =
      state &&
      safely(() =>
        state.startInside({
          name: 'render view',
          layer: 'request',
          native: 'reply.view()',
          notableMs: NOTABLE_MS,
        }),
      )
    if (!step) return call()
    const result: unknown = step.run(call)
    const end = (error?: unknown) => safely(() => state.end(step, error))
    return result instanceof Promise ? endWhenSettled(step, result, end) : result
  })

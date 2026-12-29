import {
  type AnyFunction,
  chain,
  type EndStep,
  endWhenSettled,
  failureOf,
  nameOf,
  NOTABLE_MS,
  safely,
  type Step,
  wrapFunction,
} from '@vittas/sdk'
import { describeFallback, describeHandler, describeHook } from './describe'
import { type Done, type HookName, type Reply, type Request, type RouteOptions } from './fastify'
import { type RequestState, stateOf, WORK } from './request'

/** Fastify adds this to the HEAD route that it makes for every GET route */
const BUILT_IN = ['headRouteOnSendHandler']

type Call = {
  request: Request | undefined
  reply: Reply
  start: (state: RequestState) => Step | undefined
  run: (done?: Done) => unknown
  /** Only hooks have one */
  done?: Done
  /** The app itself calls this function, so it may keep and compare what it gets */
  isCalledByApp?: boolean
}

/** The reply can be waited for too, until the caller has the answer. The function is done long before that. */
function isWork(result: unknown, reply: Reply) {
  if (typeof result !== 'object' || result === null || result === reply) return false
  try {
    return typeof (result as { then?: unknown }).then === 'function'
  } catch {
    // A strict Proxy. Fastify asks it too.
    return false
  }
}

/** A query can be a Promise too, but one that starts only when someone waits for it */
const isPlainPromise = (result: unknown): result is Promise<unknown> =>
  Object.getPrototypeOf(result) === Promise.prototype

/** A function is done when it calls back, when what it returned settles or when it answers, whichever comes first */
function trace({ request, reply, start, run, done, isCalledByApp = false }: Call) {
  const state = stateOf(request)
  const step = state && safely(() => start(state))
  if (!step) return run(done)
  const end: EndStep = (error) => safely(() => state.end(step, error))
  const leave =
    done &&
    ((...signal: Parameters<Done>) => {
      end(signal[0] || undefined)
      return step.exit(() => done(...signal))
    })
  let result: unknown
  try {
    result = step.run(() => run(leave))
  } catch (error) {
    end(failureOf(error))
    throw error
  }
  if (!isWork(result, reply)) return result
  if (isCalledByApp || !isPlainPromise(result)) return endWhenSettled(step, result, end)
  // Only Fastify gets this one, and all it does is wait for it
  return chain(
    result,
    (value) => {
      end(undefined)
      return value
    },
    end,
  )
}

const isFunction = (value: unknown): value is AnyFunction => typeof value === 'function'

export function traceHook(hook: AnyFunction, kind: HookName, prefix?: string) {
  if (BUILT_IN.includes(nameOf(hook))) return hook
  const description = describeHook(hook, kind, prefix)
  return wrapFunction(hook, (call, args) => {
    const [request, reply, value] = args
    return trace({
      request,
      reply,
      done: isFunction(args.at(-1)) ? args.at(-1) : undefined,
      start(state) {
        if (kind === 'onError') state.failed(value)
        // The hooks before the answer is sent get it as text, so Fastify has just made that
        if (kind === 'onSend') state.next(WORK.write)
        return kind === 'onResponse' ? state.startLate(description) : state.start(description)
      },
      run: (leave) => (leave ? call([...args.slice(0, -1), leave]) : call()),
    })
  })
}

export function traceHandler(handler: AnyFunction, route: Omit<RouteOptions, 'handler'>, name: string) {
  const describe = describeHandler(route, name)
  return wrapFunction(handler, (call, [request, reply]) =>
    trace({
      request,
      reply,
      start: (state) => state.start(describe(request)),
      run: () => call(),
    }),
  )
}

export function traceErrorHandler(handler: AnyFunction, prefix?: string) {
  const description = describeFallback(handler, 'error handler', prefix)
  return wrapFunction(handler, (call, [error, request, reply]) =>
    trace({
      request,
      reply,
      start(state) {
        state.failed(error)
        return state.start(description)
      },
      run: () => call(),
    }),
  )
}

export function traceNotFoundHandler(handler: AnyFunction, prefix?: string) {
  const description = describeFallback(handler, 'not found handler', prefix)
  return wrapFunction(handler, (call, [request, reply]) =>
    trace({ request, reply, start: (state) => state.start(description), run: () => call() }),
  )
}

/** `reply.view()` returns before the template is done, and then answers with it. An app can also have something else with this name. */
export const traceView = (view: AnyFunction) =>
  wrapFunction(view, (call, _, reply) =>
    trace({
      request: (reply as Reply | undefined)?.request,
      reply: reply as Reply,
      start: (state) =>
        state.startInside({
          name: 'render view',
          layer: 'request',
          native: 'reply.view()',
          notableMs: NOTABLE_MS,
        }),
      run: () => call(),
      isCalledByApp: true,
    }),
  )

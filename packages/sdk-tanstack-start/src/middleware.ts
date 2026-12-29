import {
  type AnyFunction,
  layerOf,
  nameOf,
  NOTABLE_MS,
  safely,
  startStep,
  type StepOptions,
  SurroundingStep,
  type Timed,
  traceCall,
  wrapFunction,
} from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import { currentRequest, type RequestTrace } from './request'
import type { Input, Middleware } from './start'
import { traceValidator } from './validator'

const { 'tanstack-start': native } = NATIVE

function enter(options: StepOptions) {
  const step = startStep(options)
  return (
    step &&
    new SurroundingStep(options, step, {
      onFail: (end) => {
        const request = currentRequest()
        if (request) request.hold(end)
        else end()
      },
    })
  )
}

/** Middleware of a server function can answer an error of what is behind it, and then its caller never sees one */
const tellingOutcome = (step: SurroundingStep, request: RequestTrace): Timed => ({
  run: (fn) => step.run(fn),
  end(error) {
    request.outcome = error
    step.end(error)
  },
})

/** Times a function that can pass the request on with `next()`. What is behind it becomes its sibling and does not count in its time. */
export const tracePassing = <F extends AnyFunction>(fn: F, options: StepOptions): F =>
  wrapFunction(fn, (call, args) => {
    const [input] = args as unknown as [Input]
    const { serverFnMeta } = input
    const request = serverFnMeta && currentRequest()
    // A guard can reject the call before the function itself is reached
    const isCalled = request && safely(() => request.isAnswering(serverFnMeta))
    const step = safely(() => enter(options))
    if (!step) return call()
    const next: AnyFunction = (...passed) => step.next(() => input.next(...passed) as unknown)
    return traceCall(isCalled ? tellingOutcome(step, request) : step, () =>
      call([{ ...input, next }] as Parameters<F>),
    )
  })

function describe(fn: AnyFunction, place: string): StepOptions {
  const name = nameOf(fn, ['server'])
  const layer = layerOf(name, 'middleware')
  return {
    name: name || `${place} middleware`,
    layer,
    native: layer === 'guard' ? native.guard : native.middleware,
    notableMs: name ? undefined : NOTABLE_MS,
  }
}

const traced = new WeakSet<Middleware>()

/**
 * Times middleware and what it is built on. Start recognizes each one by its object and runs it once per request, so the objects stay
 * and only the function in their options is replaced, before Start reads it.
 */
export function traceMiddleware(list: Middleware[] | undefined, place: string) {
  for (const middleware of list ?? []) {
    if (traced.has(middleware)) continue
    traced.add(middleware)
    const { options } = middleware
    traceMiddleware(options.middleware, place)
    if (options.validator) options.validator = traceValidator(options.validator)
    if (options.server) options.server = tracePassing(options.server, describe(options.server, place))
  }
}

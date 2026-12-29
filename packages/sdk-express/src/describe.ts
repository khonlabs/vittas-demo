import { type AnyFunction, isAsync, layerOf, nameOf, NOTABLE_MS, type StepOptions } from '@vittas/sdk'
import { FW, NATIVE } from '@vittas/semantics'
import type { Layer, Request, Route } from './express'
import type { RequestState } from './request'

const { express: native } = NATIVE

/** `express.json()` and the others like it, which most apps run on every request even without a body */
const PARSERS = ['jsonParser', 'urlencodedParser', 'rawParser', 'textParser']

/** What Express calls a function without a name, and the names that libraries give to every function they return, such as `express-async-handler` */
const MEANINGLESS = ['<anonymous>', 'handler', 'middleware', 'asyncUtilWrap', 'wrapper', 'wrapped']

type Facts = Pick<StepOptions, 'name' | 'layer' | 'native' | 'notableMs'> & {
  /** The function that this was read from. An app can put another one in the same layer. */
  handle: AnyFunction
  isAsync: boolean
}

const known = new WeakMap<Layer, Facts>()

function readFacts(layer: Layer): Facts {
  const { handle } = layer
  const name = nameOf(layer, MEANINGLESS)
  const isParser = PARSERS.includes(name)
  const kind = isParser ? 'pipe' : layerOf(name, 'middleware')
  return {
    name,
    layer: kind,
    native: isParser ? native.pipe : kind === 'guard' ? native.guard : native.middleware,
    notableMs: name && !isParser ? undefined : NOTABLE_MS,
    handle,
    isAsync: isAsync(handle),
  }
}

/** What stays the same for every request, because looking at a name takes longer than the rest */
export function factsOf(layer: Layer) {
  const before = known.get(layer)
  if (before?.handle === layer.handle) return before
  const facts = readFacts(layer)
  known.set(layer, facts)
  return facts
}

/**
 * Nothing comes after the last function of a route, so that one answers. The others look like middleware.
 * In `.get(list).all(notAllowed)` both do, each for its own methods.
 */
function isHandler(layer: Layer, { stack, methods }: Route, method: string) {
  const name = method.toLowerCase()
  const wanted = name === 'head' && !methods.head ? 'get' : name
  // A route can end with an error handler of its own, which has 4 parameters
  const lastOf = (own?: string) => stack.findLast((other) => other.handle.length <= 3 && other.method === own)
  return layer === lastOf(layer.method && wanted)
}

const attributesOf = ({ module }: RequestState) => (module ? { [FW.module]: module } : undefined)

export function describeFunction(layer: Layer, request: Request, state: RequestState): StepOptions {
  const { name, layer: kind, native: own, notableMs } = factsOf(layer)
  const attributes = attributesOf(state)
  const { route } = state
  const { method = 'GET' } = request
  if (route && isHandler(layer, route.route, method))
    return {
      name: name || `${method} ${route.pattern}`,
      layer: 'handler',
      native: native.handler,
      attributes,
    }
  return {
    name: name || `middleware on ${state.path || '/'}`,
    layer: kind,
    native: own,
    attributes,
    notableMs,
  }
}

export function describeErrorHandler(layer: Layer, state: RequestState): StepOptions {
  const { name } = factsOf(layer)
  return {
    name: name || 'error handler',
    layer: 'middleware',
    native: 'error handler',
    attributes: attributesOf(state),
    notableMs: name ? undefined : NOTABLE_MS,
  }
}

/** `app.param('id', ...)`, which often loads what the parameter is about */
export const describeParam = (param: string, state: RequestState): StepOptions => ({
  name: `param ${param}`,
  layer: 'pipe',
  native: 'param callback',
  attributes: attributesOf(state),
  notableMs: NOTABLE_MS,
})

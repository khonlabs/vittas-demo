import { layerOf, nameOf, NOTABLE_MS, type StepOptions } from '@vitthas/sdk'
import { FW, NATIVE } from '@vitthas/semantics'
import type { Layer, Request } from './express'
import type { RequestState } from './request'

const { express: native } = NATIVE

/** `express.json()` and the others like it, which most apps run on every request even without a body */
const PARSERS = ['jsonParser', 'urlencodedParser', 'rawParser', 'textParser']

/** Names that libraries give to the functions they return, such as `express-async-handler` */
const MEANINGLESS = ['handler', 'middleware', 'asyncUtilWrap', 'wrapper', 'wrapped']

const ownName = (layer: Layer) => nameOf(layer.handle, MEANINGLESS)

/** Nothing comes after the last function of a route, so that one answers. The others look like middleware. */
function isHandler(layer: Layer, { route, method = 'GET' }: Request) {
  if (!route?.stack.includes(layer)) return false
  const name = method.toLowerCase()
  const wanted = name === 'head' && !route.methods.head ? 'get' : name
  return route.stack.findLast((other) => !other.method || other.method === wanted) === layer
}

const attributesOf = ({ module }: RequestState) => (module ? { [FW.module]: module } : undefined)

export function describeFunction(layer: Layer, request: Request, state: RequestState): StepOptions {
  const name = ownName(layer)
  const attributes = attributesOf(state)
  if (isHandler(layer, request))
    return {
      name: name || `${request.method} ${state.route}`,
      layer: 'handler',
      native: native.handler,
      attributes,
    }
  if (PARSERS.includes(name))
    return { name, layer: 'pipe', native: native.pipe, attributes, notableMs: NOTABLE_MS }
  const kind = layerOf(name, 'middleware')
  return {
    name: name || `middleware on ${state.pathOf(layer) || '/'}`,
    layer: kind,
    native: kind === 'guard' ? native.guard : native.middleware,
    attributes,
    notableMs: name ? undefined : NOTABLE_MS,
  }
}

export function describeErrorHandler(layer: Layer, state: RequestState): StepOptions {
  const name = ownName(layer)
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

import { isAsync, layerOf, nameOf, type RequestLayer } from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import type { Handler } from './hono'

const { hono: native } = NATIVE

/** What can be told from the function alone, before knowing which request it answers */
export type Description = {
  /** Empty when the app gave it no name */
  name: string
  layer: RequestLayer
  native: string
  /** Hono tells middleware from handlers in the same way in `showRoutes()` */
  isMiddleware: boolean
  /** Every call makes a Promise that nobody else has */
  isAsync: boolean
  /** Comes from an app that answers its own errors, so an error never leaves this function */
  answersErrors: boolean
}

/** Middleware that comes with Hono and whose name does not say that it rejects requests */
const BUILT_IN: Record<string, RequestLayer> = { bodyLimit: 'pipe', ipRestriction: 'guard', jwk: 'guard' }

/** Hono 4 gives the name `handler` to every app that is added with `app.mount()` */
const MEANINGLESS = ['handler']

/** An app with its own `onError` wraps its handlers when it becomes a part of another app, and keeps the original here */
const COMPOSED = '__COMPOSED_HANDLER'

function originalOf(handler: Handler): Handler {
  const { [COMPOSED]: inner } = handler as { [COMPOSED]?: Handler }
  return typeof inner === 'function' ? originalOf(inner) : handler
}

/** The name of a validator until it is known what it checks */
export const VALIDATOR = 'validator'

/** `validator()` of Hono, which the packages for Zod, Valibot and others build on, returns a function without a name that calls this */
const isValidator = (handler: Handler) =>
  Function.prototype.toString.call(handler).includes('addValidatedData')

function read(handler: Handler): Description {
  const original = originalOf(handler)
  const own = nameOf(original, MEANINGLESS)
  const isMiddleware = original.length > 1
  const common = { isMiddleware, isAsync: isAsync(handler), answersErrors: original !== handler }
  if (isMiddleware && (!own || own === VALIDATOR) && isValidator(original))
    return { ...common, name: VALIDATOR, layer: 'pipe', native: native.pipe }
  const layer = layerOf(own, BUILT_IN[own] ?? 'middleware')
  return { ...common, name: own, layer, native: layer === 'guard' ? native.guard : native.middleware }
}

const known = new WeakMap<Handler, Description>()

export function describe(handler: Handler) {
  const description = known.get(handler) ?? read(handler)
  known.set(handler, description)
  return description
}

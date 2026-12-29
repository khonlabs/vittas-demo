import { layerOf, nameOf, NOTABLE_MS, type StepOptions } from '@vittas/sdk'
import { FW, NATIVE } from '@vittas/semantics'
import type { Middleware, Router } from './koa'

const { koa } = NATIVE

const NATIVES: Partial<Record<StepOptions['layer'], string>> = { guard: koa.guard, pipe: koa.pipe }

/** The name that `koa-jwt` gives to its function, and `koa-mount` and others when they are given none */
const MEANINGLESS = ['middleware', 'dispatch']

/** `koa-mount` returns a function without a name, and only its source tells where it is from */
const isMount = (middleware: Middleware) =>
  !middleware.name && Function.prototype.toString.call(middleware).includes('mountPath')

const ownName = (middleware: Middleware) => {
  const name = middleware._name || nameOf(middleware, MEANINGLESS)
  return name || (isMount(middleware) ? 'mount' : '')
}

/** Middleware without a name of its own is only worth showing when it took time */
function describe(own: string, fallback: string): StepOptions {
  const layer = layerOf(own, 'middleware')
  return {
    name: own || fallback,
    layer,
    native: NATIVES[layer] ?? koa.middleware,
    notableMs: own && own !== 'mount' ? undefined : NOTABLE_MS,
  }
}

export const describeMiddleware = (middleware: Middleware) => describe(ownName(middleware), 'middleware')

/** The function that answers. `fallback` is for one without a name. */
export const describeHandler = (middleware: Middleware, fallback: string): StepOptions => ({
  name: ownName(middleware) || fallback,
  layer: 'handler',
  native: koa.handler,
})

/** What a function in a router does that is not the last one of its route */
export function describeInRouter(middleware: Middleware, { prefix }: Router['opts']): StepOptions {
  // `router.param('id', ...)`, which often loads what the parameter is about
  if (typeof middleware.param === 'string')
    return {
      name: `param ${middleware.param}`,
      layer: 'pipe',
      native: 'param middleware',
      notableMs: NOTABLE_MS,
    }
  return describe(ownName(middleware), `middleware on ${prefix || '/'}`)
}

export const moduleOf = ({ prefix }: Router['opts']) => (prefix ? { [FW.module]: prefix } : undefined)

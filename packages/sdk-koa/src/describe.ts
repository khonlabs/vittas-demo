import { layerOf, nameOf, NOTABLE_MS, type StepOptions } from '@vittas/sdk'
import { FW, NATIVE } from '@vittas/semantics'
import { asGiven } from './given'
import type { Middleware, Router } from './koa'

const { koa } = NATIVE

/** Names that libraries give to every function that they make: `koa-jwt`, `koa-mount`, `koa-convert`, `co`, `routing-controllers` and `koa-joi-router` */
const MEANINGLESS = ['middleware', 'dispatch', 'converted', 'createPromise', 'routeHandler', 'handler']

/** `koa-mount` returns a function without a name, and only its source tells where it is from */
const isMount = (middleware: Middleware) =>
  !middleware.name && Function.prototype.toString.call(middleware).includes('mountPath')

function ownName(middleware: Middleware) {
  const given = asGiven(middleware)
  return given._name || nameOf(given, MEANINGLESS)
}

const nativeOf = (layer: StepOptions['layer'], name: string) => {
  if (layer === 'guard') return koa.guard
  // A function that checks the input is a pipe too
  return layer === 'pipe' && /body/i.test(name) ? koa.pipe : koa.middleware
}

/** Middleware without a name of its own is only worth showing when it took time */
function describe(own: string, fallback: string): StepOptions {
  const layer = layerOf(own, 'middleware')
  return {
    name: own || fallback,
    layer,
    native: nativeOf(layer, own),
    notableMs: own && own !== 'mount' ? undefined : NOTABLE_MS,
  }
}

const describeOwn = (middleware: Middleware, fallback: string) =>
  describe(ownName(middleware) || (isMount(asGiven(middleware)) ? 'mount' : ''), fallback)

export const describeMiddleware = (middleware: Middleware) => describeOwn(middleware, 'middleware')

/** The function that answers. `fallback` is for one without a name. */
export const describeHandler = (middleware: Middleware, fallback: string): StepOptions => ({
  name: ownName(middleware) || fallback,
  layer: 'handler',
  native: koa.handler,
})

/** What a function in a router does that is not the last one of its route */
export function describeInRouter(middleware: Middleware, { prefix }: Router['opts']): StepOptions {
  // `router.param('id', ...)`, which often loads what the parameter is about
  const { param } = asGiven(middleware)
  if (typeof param === 'string')
    return {
      name: `param ${param}`,
      layer: 'pipe',
      native: 'param middleware',
      notableMs: NOTABLE_MS,
    }
  return describeOwn(middleware, `middleware on ${prefix || '/'}`)
}

export const moduleOf = ({ prefix }: Router['opts']) => (prefix ? { [FW.module]: prefix } : undefined)

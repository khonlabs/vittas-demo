import { layerOf, nameOf, NOTABLE_MS, type StepOptions } from '@vitthas/sdk'
import { FW, NATIVE } from '@vitthas/semantics'
import type { Context, Layer, Middleware } from './koa'

const { koa } = NATIVE

const NATIVES: Partial<Record<StepOptions['layer'], string>> = { guard: koa.guard, pipe: koa.pipe }

/** The name that `koa-jwt` gives to its function, and `koa-mount` and others when they are given none */
const MEANINGLESS = ['middleware', 'dispatch']

const ownName = (middleware: Middleware) => middleware._name || nameOf(middleware, MEANINGLESS)

/** What a function added with `app.use()` does. The last one answers when the app has no router. */
export function describeMiddleware(middleware: Middleware, isLast = false): StepOptions {
  const name = ownName(middleware)
  if (isLast) return { name: name || 'handler', layer: 'handler', native: koa.handler }
  const layer = layerOf(name, 'middleware')
  return {
    name: name || 'middleware',
    layer,
    native: NATIVES[layer] ?? koa.middleware,
    notableMs: name ? undefined : NOTABLE_MS,
  }
}

/** What a function in a router does. `route` is the one that it answers. */
export function describeInRouter(
  middleware: Middleware,
  { method, router }: Context,
  route: Layer | undefined,
): StepOptions {
  const prefix = router?.opts.prefix
  const attributes = prefix ? { [FW.module]: prefix } : undefined
  if (route)
    return {
      name: ownName(middleware) || `${method} ${route.path}`,
      layer: 'handler',
      native: koa.handler,
      attributes,
    }
  // `router.param('id', ...)`, which often loads what the parameter is about
  if (middleware.param)
    return {
      name: `param ${middleware.param}`,
      layer: 'pipe',
      native: 'param middleware',
      attributes,
      notableMs: NOTABLE_MS,
    }
  const options = describeMiddleware(middleware)
  return { ...options, name: ownName(middleware) || `middleware on ${prefix ?? '/'}`, attributes }
}

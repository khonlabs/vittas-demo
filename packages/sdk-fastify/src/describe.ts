import { type AnyFunction, layerOf, nameOf, NOTABLE_MS, type StepOptions } from '@vittas/sdk'
import { FW, NATIVE } from '@vittas/semantics'
import { type HookName, HOOKS, type Request, type RouteOptions } from './fastify'

const { fastify: native } = NATIVE

/** Names that a function gets from the option it was written in, such as `{ preHandler: async () => {} }`, or from `@fastify/otel`, which Sentry uses */
const MEANINGLESS = [...HOOKS, 'handler', 'errorHandler', 'handlerWrapped']

const attributesOf = (prefix: string | undefined) => (prefix ? { [FW.module]: prefix } : undefined)

export function describeHook(
  hook: (...args: never[]) => unknown,
  kind: HookName,
  prefix?: string,
): StepOptions {
  const name = nameOf(hook, MEANINGLESS)
  return {
    name: name || `${kind} hook`,
    layer: layerOf(name, 'middleware'),
    native: `${kind} hook`,
    attributes: attributesOf(prefix),
    // The caller does not wait for `onResponse`
    notableMs: name && kind !== 'onResponse' ? undefined : NOTABLE_MS,
  }
}

/** Empty when the app gave it none */
export const nameOfHandler = (handler: unknown) =>
  typeof handler === 'function' ? nameOf(handler as AnyFunction, MEANINGLESS) : ''

/** Most is known when the route is added. Only one for several methods is called after the method of each request. */
export function describeHandler(
  { method, url, prefix }: Omit<RouteOptions, 'handler'>,
  own: string,
): (request: Request) => StepOptions {
  const description = {
    name: own || `${String(method)} ${url}`,
    layer: 'handler',
    native: native.handler,
    attributes: attributesOf(prefix),
  } satisfies StepOptions
  if (own || typeof method === 'string') return () => description
  return (request) => ({ ...description, name: `${request.method} ${url}` })
}

/** The functions that answer when no handler did */
export function describeFallback(
  handler: (...args: never[]) => unknown,
  kind: 'error handler' | 'not found handler',
  prefix?: string,
): StepOptions {
  const name = nameOf(handler, MEANINGLESS)
  return {
    name: name || kind,
    layer: 'middleware',
    native: kind,
    attributes: attributesOf(prefix),
    notableMs: name ? undefined : NOTABLE_MS,
  }
}

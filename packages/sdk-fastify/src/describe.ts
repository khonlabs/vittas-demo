import { layerOf, nameOf, NOTABLE_MS, type StepOptions } from '@vitthas/sdk'
import { FW, NATIVE } from '@vitthas/semantics'
import { type HookName, HOOKS, type Request } from './fastify'

const { fastify: native } = NATIVE

/** Names that a function gets from the option it was written in, such as `{ preHandler: async () => {} }` */
const MEANINGLESS = [...HOOKS, 'handler', 'errorHandler']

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
    // The caller already has the answer when `onResponse` runs
    notableMs: name && kind !== 'onResponse' ? undefined : NOTABLE_MS,
  }
}

export const describeHandler = (
  handler: (...args: never[]) => unknown,
  { method, routeOptions }: Request,
  prefix?: string,
): StepOptions => ({
  name: nameOf(handler, MEANINGLESS) || `${method} ${routeOptions.url}`,
  layer: 'handler',
  native: native.handler,
  attributes: attributesOf(prefix),
})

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

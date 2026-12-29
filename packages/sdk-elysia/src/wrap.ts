import { addStep, type AnyFunction, endWhenSettled, type Measured } from '@vittas/sdk'
import { type RequestStep } from './request'

/** Our function around one of the app, and that one */
const originals = new WeakMap<AnyFunction, AnyFunction>()

export const isOurs = (fn: AnyFunction) => originals.has(fn)

/**
 * Puts a step around a function of the app. Elysia decides how to call a function from its source text and its constructor, and ours shows those of the original.
 * An app and its plugin can both use the SDK, and only the last one knows the whole route, so its step takes the place of the one before.
 */
export function wrap<S extends Measured>(
  fn: AnyFunction,
  start: (args: unknown[]) => S | undefined,
  finish?: <T>(step: S, result: T) => T,
): AnyFunction {
  const original = originals.get(fn) ?? fn
  const ours = addStep(original, start, finish)
  originals.set(ours, original)
  return ours
}

/** A function that Elysia calls during a request */
export const wrapInRequest = (fn: AnyFunction, start: (args: unknown[]) => RequestStep | undefined) =>
  wrap(fn, start, (step, result) => endWhenSettled(step, result, (error, value) => step.settle(error, value)))

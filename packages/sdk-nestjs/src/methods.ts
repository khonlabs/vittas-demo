import {
  type AnyFunction,
  type Around,
  type Latest,
  NOTABLE_MS,
  startStep,
  type Step,
  traceFunction,
  wrapFunction,
} from '@vittas/sdk'
import { FW, NATIVE } from '@vittas/semantics'
import { endWithResult } from './observable'

/** NestJS decorators store metadata on the function itself, so the wrapper needs the same metadata or the route disappears */
function withMetadataOf<F extends AnyFunction>(method: F, wrapper: F): F {
  for (const key of Reflect.getMetadataKeys(method)) {
    Reflect.defineMetadata(key, Reflect.getMetadata(key, method), wrapper)
  }
  return wrapper
}

export const wrapMethod = <F extends AnyFunction>(method: F, around: Around<F>) =>
  withMetadataOf(method, wrapFunction(method, around))

/** Times every call of a method that may return an Observable. `latest` is for a method that is inherited. */
export const traceMethod = <F extends AnyFunction>(
  method: F,
  start: (args: Parameters<F>) => Step | undefined,
  latest?: Latest,
) => withMetadataOf(method, traceFunction(method, start, endWithResult, latest))

/** A method of an `@Injectable` class, or of what a factory or a value gave */
export function traceProviderMethod(method: AnyFunction, name: string, module: string, latest?: Latest) {
  const step = {
    name,
    layer: 'provider',
    native: NATIVE.nestjs.provider,
    attributes: { [FW.module]: module },
    notableMs: NOTABLE_MS,
  } as const
  return traceMethod(method, () => startStep(step), latest)
}

import type { Type } from '@nestjs/common'
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host.js'
import { RouterExecutionContext } from '@nestjs/core/router/router-execution-context.js'
import { type AnyFunction, originalOf, replaceMethod, startStep, wrapFunction } from '@vittas/sdk'
import { FW, NATIVE } from '@vittas/semantics'
import { traceMethod } from './methods'
import { nameOf } from './names'

/** The module of every controller and gateway */
const modules = new WeakMap<Type, string>()

export const setModuleOf = (type: Type, module: string) => void modules.set(type, module)

/** NestJS asks for the handlers of a request-scoped controller again in every request */
const handlers = new WeakMap<Type, Map<string, AnyFunction>>()

/** Times a handler of a controller or a gateway. The class keeps the method that the app wrote. */
export function traceHandler(instance: object, method: string, handler: AnyFunction, native: string) {
  const type = instance.constructor as Type
  const known = handlers.get(type) ?? new Map<string, AnyFunction>()
  handlers.set(type, known)
  const traced = known.get(method)
  if (traced && originalOf(traced) === handler) return traced
  const step = {
    name: `${nameOf(instance)}.${method}`,
    layer: 'handler',
    native,
    attributes: { [FW.module]: modules.get(type) },
  } as const
  const wrapper = traceMethod(handler, () => startStep(step))
  known.set(method, wrapper)
  return wrapper
}

/**
 * NestJS gives the handler of a route to guards, interceptors and param decorators, and calls it after them.
 * Only the call is replaced. A guard has to get the function that the app wrote, because it may look up in a Map what a decorator saved for it.
 */
export function traceHandlers() {
  replaceMethod(RouterExecutionContext.prototype, 'create', (create) =>
    wrapFunction(create, (call, [instance, handler, method, ...rest]) =>
      call([instance, traceHandler(instance, method, handler, NATIVE.nestjs.handler), method, ...rest]),
    ),
  )
  replaceMethod(ExecutionContextHost.prototype, 'getHandler', (getHandler) =>
    wrapFunction(getHandler, (call) => originalOf(call())),
  )
}

import { Injector } from '@nestjs/core/injector/injector.js'
import type { InstanceWrapper } from '@nestjs/core/injector/instance-wrapper.js'
import { NOTABLE_MS, replaceMethod, safely, startStep, traceFunction, wrapFunction } from '@vittas/sdk'
import { isArrowMiddleware, traceArrowMiddleware } from './middleware'
import { nameOf } from './names'
import { isObject, traceArrowFunctions, traceValue } from './values'

/** NestJS's own modules, whose factories return parts of the framework */
const isInternal = ({ host }: InstanceWrapper) => host?.metatype.name === 'InternalCoreModule'

function traceInstance(instance: unknown, wrapper: InstanceWrapper) {
  const { host, inject, metatype, token, subtype, isAlias } = wrapper
  if (!isObject(instance)) return
  if (isArrowMiddleware(metatype)) return traceArrowMiddleware(instance)
  if (subtype || isAlias || isInternal(wrapper) || host?.providers.get(token) !== wrapper) return
  if (inject) traceValue(wrapper, instance)
  else traceArrowFunctions(instance, wrapper)
}

/** Every provider and middleware is created here, including those created again for each request */
export function traceInstances() {
  replaceMethod(Injector.prototype, 'instantiateClass', (create) =>
    wrapFunction(create, (call, [, wrapper]) => {
      const creating = call() as Promise<unknown>
      // This listens first, so it is before others get the instance. Waiting for it here would change the order in which NestJS creates them.
      creating.then(
        (instance) => safely(() => traceInstance(instance, wrapper)),
        () => {},
      )
      return creating
    }),
  )
  // Creating the providers of a request can take long, for example when a factory reads the tenant from the database
  replaceMethod(Injector.prototype, 'loadPerContext', (load) =>
    traceFunction(load, ([instance]) =>
      startStep({
        name: `new ${nameOf(instance)}`,
        layer: 'provider',
        native: 'request scope',
        notableMs: NOTABLE_MS,
      }),
    ),
  )
}

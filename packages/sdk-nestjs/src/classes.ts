import type { Type } from '@nestjs/common'
import { InstanceLoader } from '@nestjs/core/injector/instance-loader.js'
import type { InstanceWrapper } from '@nestjs/core/injector/instance-wrapper.js'
import type { Module } from '@nestjs/core/injector/module.js'
import {
  type AnyFunction,
  type Latest,
  offer,
  replaceMethod,
  safely,
  traceMethods,
  wrapFunction,
} from '@vittas/sdk'
import { traceBackground } from './background'
import { isBuiltIn } from './built-in'
import { setModuleOf } from './handlers'
import { backgroundKind } from './metadata'
import { traceProviderMethod } from './methods'
import { classNameOf } from './names'
import { isClass, isKeptBy, looksForOwnMethods } from './source'
import { isConnection, isLogger, traceValue } from './values'

/** NestJS binds these to a gateway or a microservice, where they are traced in `messages.ts` */
const BOUND = ['@MessagePattern', '@EventPattern', '@SubscribeMessage']

/**
 * A parent class is often one of a library. Its names with an underscore are parts of a call, such as `_request` around every query of Prisma.
 * And others may tell a method that a class inherits from one that it writes itself: whoever put a decorator on it,
 * or a parent with `if (this.beforeSave !== Crud.prototype.beforeSave)`.
 */
function isLeftToParent(type: Type, name: string, inherited: AnyFunction) {
  const code = type as unknown as AnyFunction
  return (
    name.startsWith('_') ||
    isConnection(type.prototype) ||
    Reflect.getMetadataKeys(inherited).length > 0 ||
    isKeptBy(code, name) ||
    looksForOwnMethods(code)
  )
}

/** `trace` gets the methods that NestJS does not call by itself. `name` is `OrdersService.find`. */
function traceClass(
  type: Type,
  module: string,
  trace?: (method: AnyFunction, name: string, module: string, latest?: Latest) => AnyFunction,
) {
  setModuleOf(type, module)
  const className = classNameOf(type)
  const isTimed = trace && !isLogger(type.prototype)
  traceMethods(type.prototype, (method, original, latest) => {
    const name = `${className}.${method}`
    const kind = backgroundKind(type, method, original)
    if (kind) return BOUND.includes(kind) ? undefined : traceBackground(original, name, module, kind, latest)
    if (isBuiltIn(original) || isClass(original)) return undefined
    if (latest && isLeftToParent(type, method, original)) return undefined
    return isTimed ? trace(original, name, module, latest) : undefined
  })
}

/** Only passes an event on to the listener, which has a step of its own. Not every app installs the package, so it goes by name. */
const PASS_THROUGH = 'EventSubscribersLoader'

/** Guards, pipes, interceptors and filters are already recorded as their own steps. `useExisting` makes one of a provider. */
const enhancersOf = (modules: Module[]) =>
  new Set<unknown>(
    modules.flatMap(({ injectables, providers }) => [
      ...[...injectables.values()].map(({ metatype }) => metatype),
      ...[...providers.values()]
        .filter(({ subtype }) => subtype)
        .map(({ isAlias, inject, metatype }) => (isAlias ? inject?.[0] : metatype)),
    ]),
  )

function traceModules(modules: Module[]) {
  const enhancers = enhancersOf(modules)
  const traceProviders = (wrapper: InstanceWrapper, module: Module) => {
    const { metatype, inject, subtype } = wrapper
    if (subtype || metatype === module.metatype) return
    // Constants have no class. Only factories have `inject`, and their result is traced when it is created.
    if (!metatype) return traceValue(wrapper)
    if (inject || enhancers.has(metatype) || metatype.name === PASS_THROUGH) return
    traceClass(metatype as Type, classNameOf(module.metatype), traceProviderMethod)
  }
  for (const module of modules) {
    // Handlers of routes are traced where NestJS calls them, in `handlers.ts`
    for (const { metatype } of module.controllers.values())
      safely(() => traceClass(metatype as Type, classNameOf(module.metatype)))
    for (const wrapper of module.providers.values()) safely(() => traceProviders(wrapper, module))
  }
}

type Modules = Map<string, Module>
type Loader = { container: { getModules(): Modules } }

/**
 * Wraps the classes of modules right before NestJS creates anything from them, so it works for every scope without changing the app.
 * Later is too late: `emitter.on('paid', this.send)` in a constructor would keep a method that `emitter.off` no longer finds.
 */
export function traceClasses() {
  replaceMethod(InstanceLoader.prototype, 'createInstancesOfDependencies', (create) =>
    wrapFunction(create, (call, [modules], loader) => {
      // Not when the module is imported, because many apps set up their own OpenTelemetry between that and this
      offer()
      safely(() => {
        const created: Modules = modules ?? (loader as Loader).container.getModules()
        traceModules([...created.values()])
      })
      return call()
    }),
  )
}

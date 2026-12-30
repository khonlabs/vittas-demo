import { EventEmitter } from 'node:events'
import { types } from 'node:util'
import type { Type } from '@nestjs/common'
import type { InstanceWrapper } from '@nestjs/core/injector/instance-wrapper.js'
import { type AnyFunction, isListed, linkQueue, replaceMethods, replaceOwnMethods } from '@vittas/sdk'
import { traceBackground } from './background'
import { isBuiltIn } from './built-in'
import { backgroundKind } from './metadata'
import { traceProviderMethod } from './methods'
import { classNameOf, nameOf, nameOfValue } from './names'
import { isClass, isHandedOutBy, isKeptBy, isWrittenIn } from './source'

/** What `ClientProxy` and `ClientGrpc` of NestJS have, which are traced where they send */
const MESSAGE_CLIENT = ['send', 'emit', 'dispatchEvent']

/** Connections to a database, a queue or a broker. Their driver is traced, and would show the same work twice. */
export const isConnection = (value: object) =>
  value instanceof EventEmitter || MESSAGE_CLIENT.every((method) => method in value)

/**
 * A logger, such as the ones of nestjs-pino and nest-winston or one that the app wrote. It has a method for every level, and each of them
 * would be a step only because a line was written in it, while the line belongs to the step that logs.
 */
export const isLogger = (value: object) =>
  'error' in value && 'warn' in value && ('log' in value || 'info' in value)

/** Undefined for an object that is not from a class, such as `{ send: async () => {} }` */
const classOf = ({ constructor: type }: object) =>
  typeof type === 'function' && type !== Object ? (type as AnyFunction) : undefined

const moduleOf = ({ host }: InstanceWrapper) => (host ? classNameOf(host.metatype) : '')

/**
 * Whether a method of an object that already exists can be replaced and nobody notices, where `code` is what made the object.
 * `then` would make the object look like a Promise, and names with an underscore are for the library that made it.
 */
const isReplaceable = (name: string, method: AnyFunction, code: AnyFunction[]) =>
  name !== 'then' &&
  !name.startsWith('_') &&
  !code.some((fn) => isKeptBy(fn, name)) &&
  !(isBuiltIn(method) || isClass(method))

/** What a Proxy does with a question is up to whoever made it. Some throw, such as the strict ones of `nestjs-cls`. */
export const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !types.isProxy(value)

type Methods = Map<string, { original: AnyFunction; traced?: AnyFunction }>

/** A provider of a request is created again for each one, and has the same methods every time */
const known = new WeakMap<InstanceWrapper, Methods>()

function knownOf(wrapper: InstanceWrapper) {
  const methods: Methods = known.get(wrapper) ?? new Map()
  known.set(wrapper, methods)
  return methods
}

/**
 * A provider from `useFactory` or `useValue`.
 *
 * Only the methods of a class are timed. A function that the object itself holds, as in `{ send: async () => {} }`,
 * works without it, so the app may have given it to others, who compare it or take it off again.
 */
export function traceValue(wrapper: InstanceWrapper, value: unknown = wrapper.instance) {
  if (!isObject(value)) return
  linkQueue(value)
  const type = classOf(value)
  if (!type || isConnection(value) || isLogger(value)) return
  const code = wrapper.inject ? [type, wrapper.metatype as AnyFunction] : [type]
  const methods = knownOf(wrapper)
  replaceMethods(value, (name, original, latest) => {
    if (!latest) return undefined
    const last = methods.get(name)
    if (last?.original === original) return last.traced
    // One that `for...in` finds would show up in `Object.keys` as well
    const traced =
      isReplaceable(name, original, code) && !isListed(value, name)
        ? traceProviderMethod(
            original,
            `${nameOfValue(value, wrapper.token)}.${name}`,
            moduleOf(wrapper),
            latest,
          )
        : undefined
    methods.set(name, { original, traced })
    return traced
  })
}

/** `send = async () => {}` in a class is made with every instance. Methods are already traced on the class. */
export function traceArrowFunctions(instance: object, wrapper: InstanceWrapper) {
  const type = classOf(instance)
  if (!type || isLogger(instance) || isHandedOutBy(type)) return
  const module = moduleOf(wrapper)
  replaceOwnMethods(instance, (method, original) => {
    // A function that the class was given, such as a callback, is not its own
    const isArrow = !Object.hasOwn(original, 'prototype') && isWrittenIn(type, original)
    if (!isArrow || !isReplaceable(method, original, [type])) return undefined
    const name = `${nameOf(instance)}.${method}`
    const kind = backgroundKind(wrapper.metatype as Type, method, original)
    return kind ? traceBackground(original, name, module, kind) : traceProviderMethod(original, name, module)
  })
}

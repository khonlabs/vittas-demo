import type { Type } from '@nestjs/common'

/** What `mixin()` calls a class, new every time the app starts */
const RANDOM_NAME = /^[\da-f]{21}$/
/** A compiler to an old target makes a function of a class */
const WRITTEN_NAME = /^(?:class|function)\s+(?!extends\b)([\w$]+)/
/** esbuild shortens the name of a class and keeps the one it had in here, when it was asked to */
const KEPT_NAME = /static\s*\{\s*[\w$]+\(this,\s*"([\w$]+)"\)/

/** `AuthGuard('jwt')` would never have the same name twice, but the source of its class says that it is a `MixinAuthGuard` */
export function classNameOf(type: Type): string {
  // A class can have a static method called `name`
  if (typeof type.name === 'string' && type.name && !RANDOM_NAME.test(type.name)) return type.name
  const source = Function.prototype.toString.call(type)
  const written = (KEPT_NAME.exec(source) ?? WRITTEN_NAME.exec(source))?.[1]
  if (written) return written.replace(/^Mixin(?=.)|(?<=.)Mixin$/, '')
  // `class extends AuthGuard {}`, which decorators and mixins return too
  const parent = Object.getPrototypeOf(type)
  return typeof parent === 'function' && parent !== Function.prototype ? classNameOf(parent) : 'class'
}

/** A guard or a pipe can be any object with the right method, even one without a class, or a class with a static one */
export function nameOf(instance: object) {
  const type: unknown = typeof instance === 'function' ? instance : instance.constructor
  return typeof type === 'function' ? classNameOf(type as Type) : 'Object'
}

/** NestJS takes any object with the right method, such as the guard and the interceptor that nestjs-cls adds to every request */
export const hasClass = (instance: object) =>
  typeof instance === 'function' || ![undefined, Object].includes(instance.constructor as ObjectConstructor)

/** What a module provides something as: a class, a string or a symbol */
export const tokenName = (token: unknown) => {
  if (typeof token === 'function') return token.name
  return typeof token === 'symbol' ? (token.description ?? '') : String(token)
}

/** A factory or a value has two names, and the more specific one says more: `OrderRepository` over `Repository`, `StripeClient` over `STRIPE` */
export function nameOfValue(value: object, token: unknown) {
  const type = value.constructor?.name
  const provided = tokenName(token)
  return !type || type === 'Object' || provided.endsWith(type) ? provided : type
}

type GrpcMethod = { service?: string; rpc?: string }

const describePattern = (pattern: unknown) => {
  if (typeof pattern !== 'object' || pattern === null) return String(pattern)
  const { service, rpc } = pattern as GrpcMethod
  return service && rpc ? `${service}/${rpc}` : JSON.stringify(pattern)
}

/** The pattern as the app declared it. The subject of a message that matched `orders.*` would make every message its own route. */
export const nameOfPattern = (patterns: unknown) => [patterns].flat().map(describePattern).join(', ')

/** An email address, which can have dots of its own, so everything next to it goes too */
const EMAIL = /[^\s"/]*@[^\s"/]*/g
/** A number, also of a phone, a UUID or a key of MongoDB between dots or slashes, or as a value of an object */
const ID = /(?<=^|[./:"])(?:\+?\d+|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|[\da-f]{24})(?=$|[./,}"])/gi

/**
 * What a client sends to. An app can put an id or a person in it, as in `orders.42.paid` or `{ cmd: 'find', userId: 42 }`.
 * Then every order would be a step of its own, and the name of a step is no place for personal data.
 */
export const nameOfSubject = (pattern: unknown) =>
  nameOfPattern(pattern).replace(EMAIL, ':id').replace(ID, ':id')

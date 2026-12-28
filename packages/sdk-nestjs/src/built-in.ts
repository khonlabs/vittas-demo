import { AsyncLocalStorage } from 'node:async_hooks'
import * as common from '@nestjs/common'
import * as core from '@nestjs/core'
import type { AnyFunction } from '@vittas/sdk'
import * as rxjs from 'rxjs'
import { isNative } from './source'

/** Those with classes that an app may provide or extend. Others, such as `http2`, take long to load. */
const MODULES = 'buffer crypto events fs http https net perf_hooks stream string_decoder url util'

/** Without getters, because Node.js loads more code or warns when some of them are read */
const membersOf = (owner: object) =>
  Object.values(Object.getOwnPropertyDescriptors(owner)).map(({ value }) => value as unknown)

const isFunction = (value: unknown): value is AnyFunction => typeof value === 'function'

function findFunctions() {
  const modules = MODULES.split(' ').map((name) => process.getBuiltinModule(name) as object)
  const exported = [
    process,
    console,
    AsyncLocalStorage,
    ...modules.flatMap(membersOf),
    // These have a getter for everything they export
    ...[common, core, rxjs].flatMap((library) => Object.values(library) as unknown[]),
  ]
  const functions = new Set<unknown>(exported.filter(isFunction))
  for (const value of exported) {
    let owner: unknown = isFunction(value) ? value.prototype : value
    while (typeof owner === 'object' && owner !== null && owner !== Object.prototype) {
      for (const member of membersOf(owner)) if (isFunction(member)) functions.add(member)
      owner = Object.getPrototypeOf(owner)
    }
  }
  return functions
}

let functions: Set<unknown> | undefined

/**
 * A function or method of Node.js, NestJS or RxJS. The whole process uses them, and so does the SDK,
 * which would call itself without an end if one of them had a step.
 */
export const isBuiltIn = (fn: AnyFunction) => isNative(fn) || (functions ??= findFunctions()).has(fn)

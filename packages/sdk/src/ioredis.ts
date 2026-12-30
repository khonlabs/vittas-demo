import type { Context } from '@opentelemetry/api'
import { contexts } from './contexts'
import type { Library } from './libraries'
import { type AnyFunction, wrapFunction, wrapMethod } from './wrap-function'

type Redis = { default: { prototype: { sendCommand: AnyFunction } } }
type Command = { default: { prototype: { initPromise: AnyFunction } } }

const madeIn = new WeakMap<object, Context>()

/**
 * `ioredis` announces a command when it writes it. That can be long after the app has asked for it, while the client connects or collects a pipeline,
 * and then the work of whoever connected is running, or of nobody. So each command is written inside the work that made it.
 */
export const IOREDIS: Library[] = [
  {
    package: 'ioredis',
    file: 'built/Command.js',
    patch(loaded) {
      const { prototype } = (loaded as Command).default
      prototype.initPromise = wrapFunction(prototype.initPromise, (call, _, self) => {
        // A pipeline that tries again makes a new Promise for the same command
        if (!madeIn.has(self as object)) madeIn.set(self as object, contexts.active())
        return call()
      })
    },
  },
  {
    package: 'ioredis',
    file: 'built/Redis.js',
    patch(loaded) {
      wrapMethod((loaded as Redis).default.prototype, 'sendCommand', (original) =>
        wrapFunction(original, (call, [sent]) => {
          const inside = madeIn.get(sent)
          return inside ? contexts.with(inside, call) : call()
        }),
      )
    },
  },
]

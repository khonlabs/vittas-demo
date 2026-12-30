import type { Context } from '@opentelemetry/api'
import { contexts } from './contexts'
import type { Library } from './libraries'
import { type AnyFunction, wrapFunction, wrapMethod } from './wrap-function'

type Ioredis = {
  prototype: { sendCommand: AnyFunction }
  Command: { prototype: { initPromise: AnyFunction } }
}

/**
 * `ioredis` announces a command when it writes it. That can be long after the app has asked for it, while the client connects or collects a pipeline,
 * and then the work of whoever connected is running, or of nobody. So each command is written inside the work that made it.
 */
export const IOREDIS: Library = {
  id: 'ioredis',
  file: 'built/index.js',
  patch(loaded) {
    const { prototype: client, Command } = loaded as Ioredis
    const madeIn = new WeakMap<object, Context>()
    const { prototype: command } = Command
    command.initPromise = wrapFunction(command.initPromise, (call, _, self) => {
      // A pipeline that tries again makes a new Promise for the same command
      if (!madeIn.has(self as object)) madeIn.set(self as object, contexts.active())
      return call()
    })
    wrapMethod(client, 'sendCommand', (original) =>
      wrapFunction(original, (call, [sent]) => {
        const inside = madeIn.get(sent)
        return inside ? contexts.with(inside, call) : call()
      }),
    )
  },
}

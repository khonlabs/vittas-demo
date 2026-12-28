import {
  type AnyFunction,
  describeQueueJob,
  type Latest,
  safely,
  startJob,
  startStep,
  type Step,
  traceCall,
} from '@vittas/sdk'
import { FW } from '@vittas/semantics'
import { traceMethod, wrapMethod } from './methods'

/** Bull goes on when a processor calls `done`, whatever the method returned before that */
const traceUntilDone = (method: AnyFunction, start: (args: Parameters<AnyFunction>) => Step | undefined) =>
  wrapMethod(method, (call, [job, done, ...rest]) => {
    const step = safely(() => start([job]))
    if (!step || typeof done !== 'function') return call()
    const end = (error?: unknown, result?: unknown) => {
      step.end(error ?? undefined)
      return done(error, result)
    }
    return traceCall(
      step,
      () => call([job, end, ...rest]),
      (_, result) => result,
    )
  })

/** A method that NestJS can call by itself. The app can also call it in a request, where it is a step of that request. */
export function traceBackground(
  method: AnyFunction,
  name: string,
  module: string,
  kind: string,
  latest?: Latest,
) {
  const attributes = { [FW.module]: module }
  const step = { name, layer: 'provider', native: kind, attributes } as const
  const start = ([message]: Parameters<AnyFunction>) => {
    const inside = startStep(step)
    if (inside) return inside
    const job = kind === '@Processor' ? safely(() => describeQueueJob(message, attributes)) : undefined
    return startJob({ name, native: kind, attributes, ...job })
  }
  return kind === '@Process' && method.length > 1
    ? traceUntilDone(method, start)
    : traceMethod(method, start, latest)
}

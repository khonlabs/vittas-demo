import { ConsoleLogger, type LogLevel as NestLogLevel } from '@nestjs/common'
import {
  type AnyFunction,
  captureLine,
  getRuntime,
  type LogLevel,
  quietly,
  readValues,
  replaceMethods,
  wrapFunction,
} from '@vitthas/sdk'

const LEVELS: Record<NestLogLevel, LogLevel> = {
  verbose: 'trace',
  debug: 'debug',
  log: 'info',
  warn: 'warn',
  error: 'error',
  fatal: 'fatal',
}

/** A message can be a function that makes it, so that a level that is turned off costs nothing */
function resolve(message: unknown): unknown {
  if (typeof message !== 'function') return message
  const isClass = Function.prototype.toString.call(message).startsWith('class ')
  return isClass ? message.name : resolve((message as () => unknown)())
}

const capturePrint = (print: AnyFunction) =>
  wrapFunction(print, (call, [messages, context, level = 'log', stream, stack, params], self) => {
    const resolved = (messages as unknown[]).map((message) => resolve(message))
    const redact = (value: unknown) =>
      (self as { redact?: (value: unknown) => unknown }).redact?.(value) ?? value
    return captureLine(
      () => call([resolved, context, level, stream, stack, params]),
      () => ({
        level: LEVELS[level as NestLogLevel] ?? 'info',
        logger: context || 'NestJS',
        ...readValues(resolved.map((message) => redact(message))),
        attributes: { ...(redact(params) as object), ...(stack && { 'exception.stacktrace': stack }) },
      }),
    )
  })

/** Every level of the logger ends in these two, after the levels that are turned off were left out */
const PRINTING: Record<string, (print: AnyFunction) => AnyFunction> = {
  printMessages: capturePrint,
  // It is part of the line that was just sent
  printStackTrace: (print) => wrapFunction(print, (call) => quietly(call)),
}

/** The logger of NestJS prints by itself, without `console` */
export function captureLogger() {
  if (!getRuntime()?.sendsLogs) return
  replaceMethods(ConsoleLogger.prototype, (name, method) => PRINTING[name]?.(method))
}

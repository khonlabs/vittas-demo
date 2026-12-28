import { ConsoleLogger, type LogLevel as NestLogLevel } from '@nestjs/common'
import {
  type AnyFunction,
  captureLine,
  getRuntime,
  type LogLevel,
  quietly,
  readValues,
  replaceMethod,
  wrapFunction,
} from '@vittas/sdk'

const LEVELS: Record<NestLogLevel, LogLevel> = {
  verbose: 'trace',
  debug: 'debug',
  log: 'info',
  warn: 'warn',
  error: 'error',
  fatal: 'fatal',
}

const isClass = (value: AnyFunction) => Function.prototype.toString.call(value).startsWith('class ')

/**
 * A message can be a function that makes it. Whether NestJS calls it depends on the version and the format,
 * and it may count something, so this one only remembers what the function gave.
 */
function remember(message: unknown) {
  if (typeof message !== 'function') return { given: message, printed: () => [message] }
  if (isClass(message as AnyFunction)) return { given: message, printed: () => [message.name] }
  const made: unknown[] = []
  const given = () => {
    made[0] = (message as () => unknown)()
    return made[0]
  }
  return { given, printed: () => made }
}

const capturePrint = (print: AnyFunction) =>
  wrapFunction(print, (call, [messages, context, level = 'log', stream, stack, params], self) => {
    const remembered = (messages as unknown[]).map((message) => remember(message))
    const redact = (value: unknown) =>
      (self as { redact?: (value: unknown) => unknown }).redact?.(value) ?? value
    return captureLine(
      () => call([remembered.map(({ given }) => given), context, level, stream, stack, params]),
      () => ({
        level: LEVELS[level as NestLogLevel] ?? 'info',
        logger: context || 'NestJS',
        ...readValues(remembered.flatMap(({ printed }) => printed()).map((message) => redact(message))),
        attributes: { ...(redact(params) as object), ...(stack && { 'exception.stacktrace': stack }) },
      }),
    )
  })

/**
 * The logger of NestJS prints by itself, without `console`.
 * Every level ends in these two methods, after the levels that are turned off were left out.
 */
export function captureLogger() {
  if (!getRuntime()?.loggerOf) return
  replaceMethod(ConsoleLogger.prototype, 'printMessages', capturePrint)
  // It is part of the line that was just sent
  replaceMethod(ConsoleLogger.prototype, 'printStackTrace', (print) =>
    wrapFunction(print, (call) => quietly(call)),
  )
}

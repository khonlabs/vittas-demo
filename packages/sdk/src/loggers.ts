import { tracingChannel, type TracingChannelSubscribers } from 'node:diagnostics_channel'
import { format, stripVTControlCharacters } from 'node:util'
import { LOG_LEVELS, type LogLevel } from '@vittas/semantics'
import { captureLine, type LogLine, sendLine } from './logs'

/** Without `trace`, which prints the functions that called it. One of ours would be the first of them. */
const CONSOLE = {
  debug: 'debug',
  log: 'info',
  info: 'info',
  warn: 'warn',
  error: 'error',
} as const satisfies Partial<Record<keyof Console, LogLevel>>

const summaryOf = (value: unknown) => (value instanceof Error ? `${value.name}: ${value.message}` : value)

/** What was logged, as the terminal shows it but without colors. The stack of an error goes next to the message, not in it. */
export const readValues = (values: unknown[]) => ({
  message: stripVTControlCharacters(format(...values.map((value) => summaryOf(value)))),
  error: values.find((value) => value instanceof Error),
})

function captureConsole() {
  for (const [method, level] of Object.entries(CONSOLE) as [keyof typeof CONSOLE, LogLevel][]) {
    const write = console[method]
    console[method] = (...values: unknown[]) =>
      captureLine(
        () => write.apply(console, values),
        () => ({ level, logger: 'console', ...readValues(values) }),
      )
  }
}

/** pino tells about every line it made since version 9.10. `result` is the line, after `redact` was applied. */
type PinoLine = { result?: string; arguments: [values: unknown, message: unknown, level: number] }

type PinoError = { type?: string; message?: string; stack?: string }

/** What pino adds to every line, and what has a place of its own */
const PINO_FIELDS = new Set(['level', 'time', 'pid', 'hostname', 'msg', 'name', 'context', 'err'])

/** pino counts from 10 to 60, and an app can add levels in between */
const pinoLevel = (level: number) =>
  LOG_LEVELS[Math.min(Math.max(Math.floor(level / 10) - 1, 0), LOG_LEVELS.length - 1)]!

const firstText = (...values: unknown[]) => values.find((value) => typeof value === 'string')

function readPino({ result = '{}', arguments: [, text, level] }: PinoLine): LogLine {
  const line = JSON.parse(result) as Record<string, unknown>
  // An app can give the message another name than `msg`
  const message = firstText(line.msg, text) ?? ''
  const own = Object.entries(line).filter(([name, value]) => !PINO_FIELDS.has(name) && value !== message)
  const { type, message: reason, stack } = (line.err ?? {}) as PinoError
  return {
    level: pinoLevel(level),
    message,
    logger: firstText(line.name, line.context) ?? 'pino',
    attributes: {
      ...Object.fromEntries(own),
      ...(line.err
        ? { 'exception.type': type, 'exception.message': reason, 'exception.stacktrace': stack }
        : {}),
    },
  }
}

const capturePino = () =>
  tracingChannel<PinoLine>('pino_asJson').subscribe({
    end: (line) => sendLine(() => readPino(line)),
  } as TracingChannelSubscribers<PinoLine>)

/** Any other logger can send to OpenTelemetry by itself, which hands its lines to the provider that the SDK set up */
export function captureLoggers() {
  captureConsole()
  capturePino()
}

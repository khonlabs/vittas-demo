import type { Context } from '@opentelemetry/api'
import type { LogRecordProcessor, ReadableLogRecord, ReadWriteLogRecord } from '@opentelemetry/sdk-logs'
import { LOG_LEVELS, type LogLevel } from '@vittas/semantics'
import type { Batches } from './batches'
import { epochOf, now } from './clock'
import { contexts } from './contexts'
import { cleanErrorMessage, cleanStack } from './error-text'
import { exceptionOf } from './failure'
import { cleanLogged } from './logged-value'
import { isQuiet, quietly } from './quiet'
import { aside, getRuntime } from './runtime'
import { safely } from './safely'
import { cleanText } from './secrets'
import { keepEnclosing } from './step'

/** For everything together that was logged next to one message */
const MAX_VALUES_LENGTH = 16_384

/** One line that the app wrote to its log */
export type LogLine = {
  level: LogLevel
  message: string
  /** Who wrote it: the name of the logger, such as a class, or else what kind of logger it is */
  logger: string
  /** Values that the app logged next to the message */
  attributes?: Record<string, unknown>
  /** The error that the line is about */
  error?: Error
}

/** OpenTelemetry has four numbers for each level, so that `info` can be 9 to 12 */
const severityOf = (level: LogLevel) => LOG_LEVELS.indexOf(level) * 4 + 1

function emit({ level, message, logger, attributes, error }: LogLine) {
  const body = message.trim()
  if (!body && !error) return
  getRuntime()
    ?.loggerOf?.(logger)
    .emit({
      timestamp: epochOf(now()),
      severityNumber: severityOf(level),
      severityText: level,
      body,
      attributes: { ...attributes, ...(error && exceptionOf(error)) },
      context: contexts.active(),
    })
}

/** Sends a line that the app already wrote. Looking at the line can run code of the app, which may log again. */
export function sendLine(describe: () => LogLine) {
  if (!isQuiet()) safely(() => quietly(() => aside(() => emit(describe()))))
}

/**
 * Lets the app write a line as usual, then sends it. One line can pass through several loggers,
 * such as a NestJS logger that prints with `console.log`, so only the outermost one sends it.
 */
export function captureLine<T>(write: () => T, describe: () => LogLine): T {
  try {
    return quietly(write)
  } finally {
    sendLine(describe)
  }
}

/** Takes secrets out of a line, wherever the logger put them. Returns about how long the line is. */
function clean(record: ReadWriteLogRecord) {
  const { body, attributes, severityNumber = 0 } = record
  const { 'exception.message': message, 'exception.stacktrace': stack, ...values } = attributes
  // A line about an error has the message of the error in it, and many only have that: `logger.error(error.message)`
  const isAboutError = message || stack || severityNumber >= severityOf('error')
  const cleanString = isAboutError ? cleanErrorMessage : cleanText
  const text = typeof body === 'string' ? cleanString(body) : ''
  if (body) record.setBody(text)
  const cleaned = cleanLogged(values, MAX_VALUES_LENGTH, cleanString)
  const error = {
    ...(typeof message === 'string' && { 'exception.message': cleanErrorMessage(message) }),
    ...(typeof stack === 'string' && { 'exception.stacktrace': cleanStack(stack) }),
  }
  for (const name of Object.keys(attributes)) delete attributes[name]
  Object.assign(attributes, cleaned.value, error)
  return [text, ...Object.values(error)].reduce((sum, { length }) => sum + length, cleaned.length)
}

/** Every line passes here, also those of loggers that send to OpenTelemetry themselves */
export class CleaningLogProcessor implements LogRecordProcessor {
  readonly #batches: Pick<Batches<ReadableLogRecord>, 'add'>

  constructor(batches: Pick<Batches<ReadableLogRecord>, 'add'>) {
    this.#batches = batches
  }

  onEmit(record: ReadWriteLogRecord, parent: Context = contexts.active()) {
    // The step that wrote a line is worth showing, however short it was
    keepEnclosing(parent)
    this.#batches.add(record, clean(record))
  }

  async forceFlush() {}

  async shutdown() {}
}

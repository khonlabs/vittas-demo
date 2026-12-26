import { type Context, context, logs } from '@opentelemetry/api'
import type { LogRecordProcessor, ReadableLogRecord, ReadWriteLogRecord } from '@opentelemetry/sdk-logs'
import { LOG_LEVELS, type LogLevel } from '@vitthas/semantics'
import { now } from './clock'
import { exceptionOf } from './failure'
import { isQuiet, quietly } from './quiet'
import { safely } from './safely'
import { hideSecrets, withoutSecrets } from './secrets'
import { keepEnclosing } from './step'

/** Longer than this is a payload that someone printed whole */
const MAX_MESSAGE_LENGTH = 8_192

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
  logs.getLogger(logger).emit({
    timestamp: now(),
    severityNumber: severityOf(level),
    severityText: level,
    body,
    attributes: { ...attributes, ...(error && exceptionOf(error)) },
  })
}

/** Sends a line that the app already wrote. Looking at the line can run code of the app, which may log again. */
export function sendLine(describe: () => LogLine) {
  if (!isQuiet()) safely(() => quietly(() => emit(describe())))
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

/** Every line passes here, also those of loggers that send to OpenTelemetry themselves */
export class CleaningLogProcessor implements LogRecordProcessor {
  readonly #next: LogRecordProcessor
  readonly #onReady: ((line: ReadableLogRecord) => void) | undefined

  /** `onReady` gets every line that is about to be sent */
  constructor(next: LogRecordProcessor, onReady?: (line: ReadableLogRecord) => void) {
    this.#next = next
    this.#onReady = onReady
  }

  onEmit(record: ReadWriteLogRecord, parent: Context = context.active()) {
    // The step that wrote a line is worth showing, however short it was
    keepEnclosing(parent)
    const { body, attributes } = record
    if (typeof body === 'string') record.setBody(hideSecrets(body).slice(0, MAX_MESSAGE_LENGTH))
    for (const [name, value] of Object.entries(attributes))
      record.setAttribute(name, withoutSecrets(value, name))
    this.#onReady?.(record)
    this.#next.onEmit(record, parent)
  }

  forceFlush() {
    return this.#next.forceFlush()
  }

  shutdown() {
    return this.#next.shutdown()
  }
}

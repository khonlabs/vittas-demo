import type { LogLevel } from '@vitthas/semantics'
import type { Source } from './source'

/** One line that an app wrote to its log, whichever logger wrote it */
export type Log = Source & {
  /** epoch ms with decimals down to microseconds, because one request often writes several lines in the same millisecond */
  timeMs: number
  level: LogLevel
  /** The name of the logger, such as a class. Empty when the app did not name one. */
  logger: string
  message: string
  /** Null when it was written outside a request or job */
  traceId: string | null
  spanId: string | null
  attributes: Record<string, string>
}

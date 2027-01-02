import type { Log, LogError } from '@vittas/contracts'
import { framesInApp, parseStack } from '@vittas/core'
import { LOG_LEVELS } from '@vittas/semantics'
import { mostInteresting } from './answer'

/** What one request or the moment before an error may take of an answer, which has more to say than its log */
const MAX_LOG = 10_000

type Written = Log & { requestError?: LogError | null }

/** Where the app's own code failed, which is what matters in a stack trace of a hundred lines */
function failedAt(stacktrace = '') {
  const stack = parseStack(stacktrace)
  const frame = framesInApp(stack)[0] ?? stack[0]
  return frame && `${frame.fn} (${frame.file}:${frame.line})`
}

function toLine({ attributes, logger, spanId, message, ...log }: Written) {
  const {
    'exception.type': type,
    'exception.message': reason,
    'exception.stacktrace': stacktrace,
    ...others
  } = attributes
  return {
    ...log,
    message,
    ...(logger && { logger }),
    ...((type || reason || stacktrace) && {
      error: {
        type,
        // Most loggers write the message of the error as their own
        ...(reason && !message.includes(reason) && { message: reason }),
        at: failedAt(stacktrace),
      },
    }),
    ...(Object.keys(others).length > 0 && { attributes: others }),
    times: 1,
  }
}
type Line = ReturnType<typeof toLine>

const contentOf = ({ ts, traceId, times, ...content }: Line) => JSON.stringify(content)

/** Lines of a log without stack traces, where the same line several times in a row is one with the number of `times` */
export function linesOf(logs: Written[]): Line[] {
  const lines: Line[] = []
  for (const line of logs.map(toLine)) {
    const previous = lines.at(-1)
    if (previous && contentOf(previous) === contentOf(line)) previous.times++
    else lines.push(line)
  }
  return lines
}

const severityOf = ({ level }: Line) => LOG_LEVELS.indexOf(level)

/** The most serious lines and then the latest ones, as many as fit next to everything else in an answer */
export const shortLogOf = (logs: Log[]) =>
  mostInteresting(linesOf(logs), MAX_LOG, (a, b) => severityOf(b) - severityOf(a) || b.ts - a.ts)

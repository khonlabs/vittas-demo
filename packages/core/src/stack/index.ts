import type { StackFrame } from '@vittas/contracts'
import { dotnetFrames } from './dotnet'
import { goFrames } from './go'
import { javaFrames } from './java'
import { javascriptFrames } from './javascript'
import { phpFrames } from './php'
import { pythonFrames } from './python'

const MAX_FRAMES = 50
/** What the receiver stores of a stack trace has a few hundred lines, unless most of them are empty */
const MAX_LINES = 1_000
/** What ClickHouse has room for. It refuses a row with a much larger one, and finding the refused rows of a batch holds up everybody's data. */
const MAX_LINE_NUMBER = 2 ** 32 - 1

/**
 * Parses the stack trace of an exception, with the code that threw it first. One in a language that no parser knows
 * gives an empty list, and the fingerprint uses the type, message and route instead.
 */
export function parseStack(stacktrace: string): StackFrame[] {
  const text = stacktrace.split('\n', MAX_LINES).join('\n')
  // .NET comes before Java, which would take its values for files
  for (const parse of [goFrames, dotnetFrames, javaFrames, phpFrames, pythonFrames, javascriptFrames]) {
    const frames = parse(text)
    if (frames.length > 0)
      return frames
        .slice(0, MAX_FRAMES)
        .map((frame) => ({ ...frame, line: Math.min(frame.line, MAX_LINE_NUMBER) }))
  }
  return []
}

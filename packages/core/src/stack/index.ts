import type { StackFrame } from '@vitthas/contracts'
import { goFrames } from './go'
import { javaFrames } from './java'
import { javascriptFrames } from './javascript'
import { phpFrames } from './php'
import { pythonFrames } from './python'

const MAX_FRAMES = 50

/**
 * Parses the stack trace of an exception, with the code that threw it first. One in a language that no parser knows
 * gives an empty list, and the fingerprint uses the type, message and route instead.
 */
export function parseStack(stacktrace: string): StackFrame[] {
  for (const parse of [goFrames, javaFrames, phpFrames, pythonFrames, javascriptFrames]) {
    const frames = parse(stacktrace)
    if (frames.length > 0) return frames.slice(0, MAX_FRAMES)
  }
  return []
}

import type { StackFrame } from '@vittas/contracts'

/** What a group of errors is called in every list and message. Only the first line, because some messages go on for pages. */
export const errorTitle = ({ type, message }: { type: string; message: string }) =>
  message ? `${type}: ${message.split('\n')[0]}` : type

/** Enough to see where it failed and who called it */
const FRAMES = 5

/** The part of the stack trace that the user can fix */
export const framesInApp = (stack: StackFrame[]) => stack.filter((frame) => frame.inApp).slice(0, FRAMES)

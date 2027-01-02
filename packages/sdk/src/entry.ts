import { type Context, createContextKey, type Span } from '@opentelemetry/api'
import { deleteRPCMetadata, getRPCMetadata, type RPCMetadata } from '@opentelemetry/core'
import { now } from './clock'
import { enclosing, leaveSteps } from './step-context'

/** What the work of an app belongs to: a request or a job */
export type Entry = {
  readonly span: Span
  /** From `now()`, once it is over */
  readonly endedAt?: number | undefined
}

const ENTRY = createContextKey('vittas.entry')

/** Lets work find its request where the metadata of `node:http` is not there */
export const withEntry = (inside: Context, entry: Entry) => inside.setValue(ENTRY, entry)

/** The request that work in this context belongs to, also when it is inside a job */
export const requestOf = (inside: Context): Entry | undefined =>
  (inside.getValue(ENTRY) as Entry | undefined) ??
  (getRPCMetadata(inside) as (RPCMetadata & Entry) | undefined)

/** The request or job that work in this context belongs to. An app can also have spans of its own outside of both. */
export const entryOf = (inside: Context): Entry | undefined => enclosing(inside)?.job ?? requestOf(inside)

/** Work that starts this long after its request or job is not a part of it anymore. A timer that it set can run for as long as the app does. */
const MAX_LEFTOVER_MS = 5_000

/** A step that began before can take longer, such as an import. But one with a loop in it may never end either. */
const MAX_LONG_WORK_MS = 600_000

/** Whether the request or job has ended so long ago that what runs now only has its context because nothing replaced it */
export function isLongOver(inside: Context) {
  const endedAt = entryOf(inside)?.endedAt
  if (endedAt === undefined) return false
  return now() - endedAt > (enclosing(inside)?.isRunning ? MAX_LONG_WORK_MS : MAX_LEFTOVER_MS)
}

/** The context outside of any request or job. What the app itself has put there stays. */
export const leaveEntry = (inside: Context) => deleteRPCMetadata(leaveSteps(inside)).deleteValue(ENTRY)

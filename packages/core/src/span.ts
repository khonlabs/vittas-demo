import type { Process } from '@vittas/contracts'
import { FW, type Layer } from '@vittas/semantics'
import type { Source } from './source'

export type SpanKind = 'internal' | 'server' | 'client' | 'producer' | 'consumer'

/** An exception that OpenTelemetry recorded as a span event. The stack is not parsed yet. */
export type RawException = { type: string; message: string; stacktrace: string; process: Process }

/** The one span shape used by the whole system, whichever adapter it came from and whether it was sent as protobuf or JSON */
export type Span = Source & {
  traceId: string
  spanId: string
  parentSpanId: string | null
  /** The parent is known to have run in another process, or before this one. False when the app does not say. */
  hasRemoteParent: boolean
  /** The process it ran in, named the same as in `MetricPoint`. Empty when the app does not say. */
  instance: string
  name: string
  kind: SpanKind
  /** epoch ms with decimals down to microseconds */
  startMs: number
  durationMs: number
  framework: string
  layer: Layer
  native: string
  failed: boolean
  statusMessage: string
  attributes: Record<string, string>
  exceptions: RawException[]
}

/** Nothing in the app caught the error in this span, so the process has most likely ended */
export const isUncaught = ({ attributes }: Pick<Span, 'attributes'>) => attributes[FW.uncaught] === 'true'

export function isEntrySpan(span: Span, parent: Span | null) {
  if (isUncaught(span)) return false
  // Two libraries can measure the same work, one inside the other. A job that another job queued is not that.
  // For a request it says too little, because some frameworks pass one on to themselves with its headers
  const isFromQueue = span.kind === 'consumer' && span.hasRemoteParent
  if (!isFromQueue && parent?.kind === span.kind && parent.service === span.service) return false
  if (span.kind === 'server' || span.kind === 'consumer' || span.layer === 'job') return true
  // An outgoing span without a parent, such as connecting to the database at startup, is not work anyone asked for
  return span.parentSpanId === null && span.kind === 'internal'
}

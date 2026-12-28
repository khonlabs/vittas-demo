import { type EarlierParts, type Missing, missingFrom, type Span } from '@vittas/core'

type Pending = {
  projectId: string
  spans: Span[]
  bytes: number
  openedAt: number
  touchedAt: number
  /** Calculated when the trace goes quiet, cleared when a new span arrives */
  missing: Missing | null
}

export type TraceBufferOptions = {
  /** How much longer a complete trace waits after its last span */
  idleMs: number
  /** The other side of a call between services is missing. Longer than an SDK's export interval, usually 5 seconds. */
  serviceWaitMs: number
  /** The longest one trace is held. Requests that run longer are passed on in parts. */
  maxAgeMs: number
}

/** `key` names the trace of one project, and is the same for every part of it */
export type CompleteTrace = { key: string; projectId: string; spans: [Span, ...Span[]] }

type TraceBufferEvents = {
  onComplete: (trace: CompleteTrace) => void
  /** What is known from parts of this trace that were passed on already */
  earlierParts: (key: string) => EarlierParts | undefined
}

/** A span with its times and ids */
const SPAN_BYTES = 400
/** Around each text */
const TEXT_BYTES = 24

/**
 * Roughly how much memory a span takes. One can be a thousand times larger than another, so their number says nothing.
 * Names that it shares with every span of its service, such as the environment, are kept once and don't count.
 */
function sizeOf({ name, statusMessage, attributes, exceptions }: Span) {
  const texts = [name, statusMessage, ...Object.entries(attributes).flat()]
  for (const { type, message, stacktrace } of exceptions) texts.push(type, message, stacktrace)
  return texts.reduce((bytes, text) => bytes + TEXT_BYTES + text.length, SPAN_BYTES)
}

/** Collects spans arriving from several services into whole traces before processing. This is the heart of tail-based sampling. */
export class TraceBuffer {
  /** In the order the traces arrived */
  readonly #traces = new Map<string, Pending>()
  #bytes = 0

  constructor(
    private readonly options: TraceBufferOptions,
    private readonly events: TraceBufferEvents,
  ) {}

  get bytes() {
    return this.#bytes
  }

  add(projectId: string, spans: Span[], now = Date.now()) {
    for (const span of spans) {
      const key = `${projectId}:${span.traceId}`
      let pending = this.#traces.get(key)
      if (!pending) {
        pending = { projectId, spans: [], bytes: 0, openedAt: now, touchedAt: now, missing: null }
        this.#traces.set(key, pending)
      }
      const bytes = sizeOf(span)
      pending.spans.push(span)
      pending.bytes += bytes
      pending.touchedAt = now
      pending.missing = null
      this.#bytes += bytes
    }
  }

  /** Passes on traces that have waited enough */
  flush(now = Date.now()) {
    for (const [key, pending] of this.#traces)
      if (this.#isDue(key, pending, now)) this.#complete(key, pending)
  }

  /** Passes on every waiting trace, used when the process stops */
  drain() {
    for (const [key, pending] of this.#traces) this.#complete(key, pending)
  }

  #isDue(key: string, pending: Pending, now: number) {
    const { idleMs, serviceWaitMs, maxAgeMs } = this.options
    if (now - pending.openedAt >= maxAgeMs) return true
    const quietMs = now - pending.touchedAt
    if (quietMs < idleMs) return false
    pending.missing ??= missingFrom(pending.spans, this.events.earlierParts(key))
    if (pending.missing === 'parent') return false
    return pending.missing === 'nothing' || quietMs >= serviceWaitMs
  }

  #complete(key: string, { projectId, spans, bytes }: Pending) {
    this.#traces.delete(key)
    this.#bytes -= bytes
    const [first, ...rest] = spans
    if (first) this.events.onComplete({ key, projectId, spans: [first, ...rest] })
  }
}

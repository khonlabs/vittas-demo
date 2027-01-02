import { awaitingService, type EarlierParts, type Missing, missingFrom, type Span } from '@vittas/core'
import type { HeldBytes } from './held-bytes'

type Pending = {
  projectId: string
  spans: Span[]
  /** When each of the spans arrived */
  arrivals: number[]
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
  /** Requests that run longer are passed on in parts. Only what waits for another service then is held for that time more. */
  maxAgeMs: number
}

/** `key` names the trace of one project, and is the same for every part of it */
export type CompleteTrace = { key: string; projectId: string; spans: [Span, ...Span[]] }

type TraceBufferEvents = {
  onComplete: (trace: CompleteTrace) => void
  /** What is known from parts of this trace that were passed on already */
  earlierParts: (key: string) => EarlierParts | undefined
}

/** How long requests may wait while traces are assembled. An SDK gives up after a few seconds. */
const MAX_FLUSH_MS = 50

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

/** Roughly how much its row takes, which repeats the names that it shares */
export const rowSizeOf = (span: Span) =>
  [span.service, span.serviceVersion, span.environment, span.framework, span.native].reduce(
    (bytes, name) => bytes + name.length,
    sizeOf(span),
  )

/** Collects spans arriving from several services into whole traces before processing. This is the heart of tail-based sampling. */
export class TraceBuffer {
  /** In the order the traces arrived */
  readonly #traces = new Map<string, Pending>()
  /** Where the current look at all traces has got to. New ones come at the end, and it sees them too. */
  #round: MapIterator<[string, Pending]> | null = null

  constructor(
    private readonly options: TraceBufferOptions,
    private readonly events: TraceBufferEvents,
    /** Has every span from when it is added until its trace is passed on */
    private readonly held: HeldBytes,
  ) {}

  add(projectId: string, spans: Span[], now = Date.now()) {
    for (const span of spans) {
      const key = `${projectId}:${span.traceId}`
      let pending = this.#traces.get(key)
      if (!pending) {
        const times = { arrivals: [], openedAt: now, touchedAt: now }
        pending = { projectId, spans: [], bytes: 0, ...times, missing: null }
        this.#traces.set(key, pending)
      }
      const bytes = sizeOf(span)
      pending.spans.push(span)
      pending.arrivals.push(now)
      pending.bytes += bytes
      pending.touchedAt = now
      pending.missing = null
      this.held.add(projectId, bytes)
    }
  }

  /**
   * Passes on traces that have waited enough. When there are so many that requests would have to wait for it, it stops and answers false.
   * The next call goes on from there.
   */
  flush(now = Date.now()) {
    const { maxAgeMs, serviceWaitMs } = this.options
    const stopAt = performance.now() + MAX_FLUSH_MS
    this.#round ??= this.#traces.entries()
    for (const [key, pending] of this.#round) {
      const ageMs = now - pending.openedAt
      // By then all that was waiting at the cut had its time. Work that a request left behind can go on calling for as long as the app runs.
      if (ageMs >= maxAgeMs + serviceWaitMs) this.#complete(key, pending)
      else if (ageMs >= maxAgeMs) this.#cut(key, pending, now)
      else if (this.#isDue(key, pending, now)) this.#complete(key, pending)
      if (performance.now() > stopAt) return false
    }
    this.#round = null
    return true
  }

  /** Passes on every waiting trace, used when the process stops */
  drain() {
    for (const [key, pending] of this.#traces) this.#complete(key, pending)
  }

  #isDue(key: string, pending: Pending, now: number) {
    const { idleMs, serviceWaitMs } = this.options
    const quietMs = now - pending.touchedAt
    if (quietMs < idleMs) return false
    pending.missing ??= missingFrom(pending.spans, this.events.earlierParts(key))
    if (pending.missing === 'parent') return false
    return pending.missing === 'nothing' || quietMs >= serviceWaitMs
  }

  /** Passes on a part of work that runs for long. What arrived a moment ago stays, when the other side of a call between services can still be on its way. */
  #cut(key: string, pending: Pending, now: number) {
    const { projectId, spans, arrivals } = pending
    const arrivedAt = new Map(spans.map((span, i) => [span, arrivals[i]!]))
    const isRecent = (span: Span) => now - arrivedAt.get(span)! < this.options.serviceWaitMs
    const waiting = awaitingService(spans, isRecent)
    if (waiting.size === spans.length) return
    this.#complete(key, { ...pending, spans: spans.filter((span) => !waiting.has(span)) })
    for (const span of spans) if (waiting.has(span)) this.add(projectId, [span], arrivedAt.get(span))
  }

  #complete(key: string, { projectId, spans, bytes }: Pending) {
    this.#traces.delete(key)
    this.held.add(projectId, -bytes)
    const [first, ...rest] = spans
    if (first) this.events.onComplete({ key, projectId, spans: [first, ...rest] })
  }
}

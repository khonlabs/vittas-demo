import { setImmediate as nextTurn } from 'node:timers/promises'
import { type ClickHouse, toLogRows, toMetricRows, toRows } from '@vittas/clickhouse'
import type { SamplingPolicy } from '@vittas/contracts'
import {
  assembleTrace,
  decideSampling,
  type EarlierParts,
  type Log,
  type MetricPoint,
  type SamplingDecision,
  type Span,
} from '@vittas/core'
import type { Logger } from '@vittas/runtime'
import { MAX_ROWS_BYTES, rowsTooLarge } from '../limits'
import { RecentMap } from '../recent-map'
import { BatchWriter } from './batch-writer'
import { HeldBytes } from './held-bytes'
import { type CompleteTrace, rowSizeOf, TraceBuffer, type TraceBufferOptions } from './trace-buffer'

const TICK_MS = 500
/** Docker waits 30 seconds before killing the process */
const CLOSE_GRACE_MS = 20_000
/** For what is remembered about past traces, which is about 50,000 of them. Parts that arrive late need it. */
const REMEMBERED_BYTES = 16 * 1024 * 1024
/** Under heavy load it switches between full and free often, so an occasional warning is enough */
const FULL_WARNING_MS = 60_000

type PipelineOptions = {
  clickhouse: Pick<ClickHouse, 'insertLines'>
  log: Logger
  policyOf: (projectId: string) => SamplingPolicy
  waits: TraceBufferOptions
  /** All data that may be held, from receiving it until it is in the database */
  maxBytes: number
}

type Settled = { sampling: SamplingDecision; parts: EarlierParts }

/** Roughly how much memory it takes */
const sizeOf = ({ parts }: Settled) => 250 + parts.spanIds.byteLength + parts.steps.length * 300

/**
 * Collects complete traces, assembles requests, decides sampling and writes in batches.
 * Logs and metrics are complete when they arrive, so they only wait for the next batch.
 */
export function startPipeline({ clickhouse, log, policyOf, waits, maxBytes }: PipelineOptions) {
  const held = new HeldBytes(maxBytes)
  const writer = new BatchWriter(clickhouse, log, held)
  const settled = new RecentMap<Settled>(REMEMBERED_BYTES, sizeOf)

  function settle({ key, projectId, spans }: CompleteTrace) {
    const { traceId } = spans[0]
    try {
      const earlier = settled.get(key)
      const trace = assembleTrace(spans, earlier?.parts)
      const sampling = decideSampling(trace, policyOf(projectId), earlier?.sampling)
      settled.set(key, { sampling, parts: trace.soFar })
      writer.add(projectId, toRows(projectId, trace, sampling))
    } catch (error) {
      // One trace that cannot be processed must not take down a process holding traces of every project
      log.error('Could not assemble a trace, skipping it', { projectId, traceId, error })
    }
  }

  const buffer = new TraceBuffer(
    waits,
    { onComplete: settle, earlierParts: (key) => settled.get(key)?.parts },
    held,
  )
  let flushing = false
  const timer = setInterval(async () => {
    if (flushing) return
    flushing = true
    // What arrived in the meantime gets its turn after each part
    while (!buffer.flush()) await nextTurn()
    flushing = false
    void writer.flush()
  }, TICK_MS)

  let warnedAt = 0
  return {
    /** False when this project has no room for that many bytes more */
    accepting(projectId: string, bytes: number, now = Date.now()) {
      if (held.hasRoom(projectId, bytes)) return true
      if (now - warnedAt >= FULL_WARNING_MS) {
        warnedAt = now
        const heldBytes = { heldBytes: held.total, heldBytesOfProject: held.of(projectId) }
        log.warn('The backlog is full, apps will be asked to send again later', { projectId, ...heldBytes })
      }
      return false
    },
    /** Counts what is on its way. Less than zero gives it back. */
    hold: (projectId: string, bytes: number) => held.add(projectId, bytes),
    acceptSpans(projectId: string, spans: Span[]) {
      const rowBytes = spans.reduce((total, span) => total + rowSizeOf(span), 0)
      if (rowBytes > MAX_ROWS_BYTES) throw rowsTooLarge()
      buffer.add(projectId, spans)
    },
    acceptLogs: (projectId: string, logs: Log[]) =>
      writer.add(projectId, { logs: toLogRows(projectId, logs) }, MAX_ROWS_BYTES),
    acceptMetrics: (projectId: string, points: MetricPoint[]) =>
      writer.add(projectId, { metric_points: toMetricRows(projectId, points) }, MAX_ROWS_BYTES),
    async stop() {
      clearInterval(timer)
      buffer.drain()
      await writer.close(CLOSE_GRACE_MS)
    },
  }
}
export type Pipeline = ReturnType<typeof startPipeline>

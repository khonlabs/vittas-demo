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
  unansweredCalls,
} from '@vittas/core'
import type { Logger } from '@vittas/runtime'
import { RecentMap } from '../recent-map'
import { BatchWriter } from './batch-writer'
import { type CompleteTrace, TraceBuffer, type TraceBufferOptions } from './trace-buffer'

const TICK_MS = 500
/** Docker waits 30 seconds before killing the process */
const CLOSE_GRACE_MS = 20_000
/** Remembers decisions on past traces for parts that arrive late */
const SETTLED_TRACES = 50_000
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

type Settled = EarlierParts & { sampling: SamplingDecision }

/**
 * Collects complete traces, assembles requests, decides sampling and writes in batches.
 * Logs and metrics are complete when they arrive, so they only wait for the next batch.
 */
export function startPipeline({ clickhouse, log, policyOf, waits, maxBytes }: PipelineOptions) {
  const writer = new BatchWriter(clickhouse, log)
  const settled = new RecentMap<Settled>(SETTLED_TRACES)

  function settle({ key, projectId, spans }: CompleteTrace) {
    const { traceId } = spans[0]
    try {
      const earlier = settled.get(key)
      const trace = assembleTrace(spans, earlier)
      const sampling = decideSampling(trace, policyOf(projectId), earlier?.sampling)
      // A job that a request put in a queue is a root too, but the request itself may still be on its way
      const rootSeen =
        earlier?.rootSeen ||
        trace.requests.some(
          ({ isRoot, entry }) => isRoot && (entry.kind !== 'consumer' || entry.parentSpanId === null),
        )
      // Whoever else started it, such as a browser, can ask for more at any time
      const startSeen = trace.requests.some(({ entry }) => entry.parentSpanId === null)
      const complete =
        (earlier?.complete ?? startSeen) && !trace.unfinished && unansweredCalls(trace.spans).length === 0
      settled.set(key, { sampling, rootSeen, complete })
      writer.add(toRows(projectId, trace, sampling))
    } catch (error) {
      // One trace that cannot be processed must not take down a process holding traces of every project
      log.error('Could not assemble a trace, skipping it', { projectId, traceId, error })
    }
  }

  const buffer = new TraceBuffer(waits, {
    onComplete: settle,
    earlierParts: (key) => settled.get(key),
  })
  const timer = setInterval(() => {
    buffer.flush()
    void writer.flush()
  }, TICK_MS)

  let warnedAt = 0
  return {
    /** False when the backlog is full */
    accepting(now = Date.now()) {
      const heldBytes = buffer.bytes + writer.bytes
      if (heldBytes < maxBytes) return true
      if (now - warnedAt >= FULL_WARNING_MS) {
        warnedAt = now
        log.warn('The backlog is full, apps will be asked to send again later', { heldBytes })
      }
      return false
    },
    acceptSpans: (projectId: string, spans: Span[]) => buffer.add(projectId, spans),
    acceptLogs: (projectId: string, logs: Log[]) => writer.add({ logs: toLogRows(projectId, logs) }),
    acceptMetrics: (projectId: string, points: MetricPoint[]) =>
      writer.add({ metric_points: toMetricRows(projectId, points) }),
    async stop() {
      clearInterval(timer)
      buffer.drain()
      await writer.close(CLOSE_GRACE_MS)
    },
  }
}
export type Pipeline = ReturnType<typeof startPipeline>

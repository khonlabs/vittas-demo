import { type ClickHouse, instant, quantile, rawAs } from '@vittas/clickhouse'
import type { Span, TraceDetail, TraceSummary } from '@vittas/contracts'
import { deployAt, isAt, startsOf } from '@vittas/core'
import { type Database, listDeployments } from '@vittas/postgres'
import { isLayer } from '@vittas/semantics'
import { SUMMARY, toSummary } from './requests'

/** The route's median in the same environment comes from this long before the request, so quiet routes still have something to compare with. */
const BASELINE_MS = 24 * 60 * 60_000
/** CI may report a deploy after its first requests */
const REPORTED_WITHIN_MS = 60 * 60_000

async function spansOf({ query }: ClickHouse, projectId: string, traceId: string): Promise<Span[]> {
  const [spans, exceptions] = await Promise.all([
    query
      .table('spans')
      .select([
        'span_id',
        'parent_span_id',
        'service',
        'framework',
        'name',
        'kind',
        'layer',
        'native',
        rawAs<number, 'micros'>('toUnixTimestamp64Micro(start_time)', 'micros'),
        'duration_ms',
        'self_ms',
        'failed',
        'attributes',
      ])
      .where('project_id', 'eq', projectId)
      .where('trace_id', 'eq', traceId)
      .orderBy('start_time')
      .execute(),
    query
      .table('exceptions')
      .select(['span_id', 'type', 'message', 'stack', 'fingerprint'])
      .where('project_id', 'eq', projectId)
      .where('trace_id', 'eq', traceId)
      .execute(),
  ])
  const first = spans[0]?.micros ?? 0
  const starts = startsOf(
    spans.map((span) => ({
      id: span.span_id,
      parentId: span.parent_span_id,
      kind: span.kind,
      startMs: (span.micros - first) / 1000,
      durationMs: span.duration_ms,
    })),
  )
  const received = new Set(spans.map((span) => span.span_id))
  const errorOf = new Map(exceptions.map(({ span_id, ...error }) => [span_id, error]))
  const steps = spans.map((span) => ({
    id: span.span_id,
    // A parent that never arrived counts as none, so the span doesn't vanish from the timeline
    parentId: received.has(span.parent_span_id) ? span.parent_span_id : null,
    service: span.service,
    framework: span.framework,
    name: span.name,
    layer: isLayer(span.layer) ? span.layer : 'provider',
    native: span.native,
    queued: span.kind === 'consumer' && received.has(span.parent_span_id),
    start: starts.get(span.span_id)!,
    duration: span.duration_ms,
    self: span.self_ms,
    failed: span.failed,
    error: errorOf.get(span.span_id) ?? null,
    attributes: span.attributes,
  }))
  return steps.toSorted((a, b) => a.start - b.start)
}

type Stores = { clickhouse: ClickHouse; postgres: Database }

/** The deploy that a trace ran on. Of several services, the one that was deployed last, because a change is the likeliest cause. */
async function deployOf({ clickhouse, postgres }: Stores, projectId: string, trace: TraceSummary) {
  const ran = await clickhouse.query
    .table('requests')
    .select(['service', 'environment', 'service_version'])
    .where('project_id', 'eq', projectId)
    .where('trace_id', 'eq', trace.id)
    .groupBy(['service', 'environment', 'service_version'])
    .execute()
  const deploys = await listDeployments(postgres, projectId, {
    services: [...new Set(ran.map(({ service }) => service))],
    to: trace.ts + REPORTED_WITHIN_MS,
  })
  const found = ran.flatMap(
    ({ service, environment, service_version: version }) =>
      deployAt(deploys.filter(isAt({ service, environment })), { version, ts: trace.ts }) ?? [],
  )
  return found.toSorted((a, b) => b.ts - a.ts)[0] ?? null
}

export async function traceOf(
  { clickhouse, postgres }: Stores,
  projectId: string,
  traceId: string,
): Promise<TraceDetail | null> {
  const [entry] = await clickhouse.query
    .table('requests')
    .select([...SUMMARY])
    .where('project_id', 'eq', projectId)
    .where('trace_id', 'eq', traceId)
    .orderBy('is_root', 'DESC')
    // Sampling can keep a failed job and drop the request that queued it. The page is about what was kept.
    .orderBy('sampled', 'DESC')
    .orderBy('start_time')
    .limit(1)
    .execute()
  if (!entry) return null
  const trace = toSummary(entry)

  const [spans, [baseline], deploy] = await Promise.all([
    spansOf(clickhouse, projectId, traceId),
    clickhouse.query
      .table('requests')
      .select([quantile(0.5, 'duration_ms', 'p50')])
      .where('project_id', 'eq', projectId)
      .where('route_id', 'eq', trace.routeId)
      .where('environment', 'eq', trace.environment)
      .where('start_time', 'gte', instant(trace.ts - BASELINE_MS))
      .where('start_time', 'lte', instant(trace.ts))
      .execute(),
    deployOf({ clickhouse, postgres }, projectId, trace),
  ])
  return { trace, spans, deploy, routeP50: baseline?.p50 ?? trace.duration }
}

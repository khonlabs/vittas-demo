import {
  type ClickHouse,
  epochMs,
  type ErrorOutcome,
  instant,
  longList,
  rawAs,
  settleErrors,
} from '@vittas/clickhouse'
import { batchesOf, followErrors, hasFailed, type StoredStep } from '@vittas/core'
import type { JobContext } from '../job'

const DAY = 24 * 60 * 60_000
/** The rest gets its turn in the next run */
const TRACES_AT_ONCE = 200
/** Steps between an error and its request. Code that calls itself without an end has more, and each level is a query. */
const MAX_LEVELS = 50

type Stores = Pick<JobContext, 'clickhouse'>

/** Stored without the request or job that it happened in */
const isEarly = `impact = 'unknown' AND route_id = ''`

/**
 * Traces with an error that was stored without its request, and with a request. That can be another one, such as the one
 * that queued the job. Leave out the project to look at all of them.
 */
export function tracesToSettle({ clickhouse: { query } }: Stores, projectId?: string) {
  const early = query
    .table('exceptions')
    .select(['trace_id'])
    .where((is) => is.raw(isEarly))
    .where('time', 'gte', instant(Date.now() - DAY))
  return query
    .table('requests')
    .withCTE('early', projectId ? early.where('project_id', 'eq', projectId) : early)
    .select([
      'project_id',
      'trace_id',
      rawAs<number, 'ended'>('max(toUnixTimestamp64Milli(start_time) + duration_ms)', 'ended'),
    ])
    .where('start_time', 'gte', instant(Date.now() - 2 * DAY))
    .where((is) => is.raw('trace_id IN (SELECT trace_id FROM early)'))
    .groupBy(['project_id', 'trace_id'])
    .orderBy('ended', 'DESC')
    .limit(TRACES_AT_ONCE)
    .execute()
}

const errorsOf = ({ query }: ClickHouse, projectId: string, traceIds: string[]) =>
  query
    .table('exceptions')
    .select(['trace_id', 'span_id', 'type', 'message', rawAs<boolean, 'early'>(isEarly, 'early')])
    .where('project_id', 'eq', projectId)
    .where(longList('trace_id', 'in', traceIds))
    .execute()

async function requestsOf({ query }: ClickHouse, projectId: string, traceIds: string[]) {
  const requests = await query
    .table('requests')
    .select([
      'span_id',
      'service',
      'duration_ms',
      'failed',
      'route_id',
      'method',
      'route',
      epochMs('start_time', 'start_ms'),
    ])
    .where('project_id', 'eq', projectId)
    .where(longList('trace_id', 'in', traceIds))
    .execute()
  return requests.map(({ span_id, service, duration_ms, failed, start_ms, ...route }) => ({
    ...stepOf({ span_id, service, duration_ms, start_ms }),
    failed,
    route,
  }))
}

type Row = { span_id: string; service: string; duration_ms: number; start_ms: number }

const stepOf = ({ span_id, service, duration_ms, start_ms }: Row): StoredStep => ({
  spanId: span_id,
  parentSpanId: null,
  service,
  // Steps are stored without it
  instance: '',
  startMs: start_ms,
  durationMs: duration_ms,
  failed: false,
  statusMessage: '',
  attributes: {},
})

/** These steps with the ones around them, level by level until their requests */
async function stepsAround(
  { query }: ClickHouse,
  projectId: string,
  traceIds: string[],
  spanIds: string[],
  requestIds: ReadonlySet<string>,
) {
  const steps = new Map<string, StoredStep>()
  let level = [...new Set(spanIds)]
  for (let i = 0; i < MAX_LEVELS && level.length > 0; i++) {
    const found: StoredStep[] = []
    for (const batch of batchesOf(level)) {
      const rows = await query
        .table('spans')
        .select([
          'span_id',
          'parent_span_id',
          'service',
          'layer',
          'duration_ms',
          'failed',
          'status_message',
          'attributes',
          rawAs<number, 'start_ms'>('toUnixTimestamp64Micro(start_time) / 1000', 'start_ms'),
        ])
        .where('project_id', 'eq', projectId)
        .where(longList('trace_id', 'in', traceIds))
        .where(longList('span_id', 'in', batch))
        .execute()
      for (const { parent_span_id, status_message, attributes, layer, failed, ...row } of rows)
        found.push({
          ...stepOf(row),
          parentSpanId: parent_span_id || null,
          failed: hasFailed({ attributes, layer, failed }),
          statusMessage: status_message,
          attributes,
        })
    }
    for (const step of found) steps.set(step.spanId, step)
    const around = found.flatMap(({ spanId, parentSpanId }) =>
      parentSpanId === null || requestIds.has(spanId) || steps.has(parentSpanId) ? [] : parentSpanId,
    )
    level = [...new Set(around)]
  }
  return [...steps.values()]
}

/**
 * The receiver passes on what has ended of a request or job that runs for long, and can't say yet what the errors in it do.
 * When it is over, this finds out where they happened and what came of them, from the steps that were stored. So everything
 * that reads errors later finds them like all others.
 */
export async function settleEarlyErrors({ clickhouse }: Stores, projectId: string, traceIds: string[]) {
  const [errors, requests] = await Promise.all([
    errorsOf(clickhouse, projectId, traceIds),
    requestsOf(clickhouse, projectId, traceIds),
  ])
  const found = errors.map(({ trace_id, span_id, ...error }) => ({
    ...error,
    traceId: trace_id,
    spanId: span_id,
  }))
  const steps = await stepsAround(
    clickhouse,
    projectId,
    traceIds,
    found.map(({ spanId }) => spanId),
    new Set(requests.map(({ spanId }) => spanId)),
  )
  const settled = followErrors(found, steps, requests).filter(({ error }) => error.early)
  const alike = Map.groupBy(settled, ({ request: { route }, impact }) => `${route.route_id} ${impact}`)
  for (const same of alike.values())
    for (const batch of batchesOf(same)) {
      const [{ request, impact }] = batch as [(typeof batch)[number]]
      const outcome: ErrorOutcome = {
        route: request.route,
        impact,
        traceIds: [...new Set(batch.map(({ error }) => error.traceId))],
        spanIds: batch.map(({ error }) => error.spanId),
      }
      await settleErrors(clickhouse, projectId, outcome)
    }
}

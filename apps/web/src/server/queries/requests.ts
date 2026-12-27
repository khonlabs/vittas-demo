import {
  type ClickHouse,
  count,
  type CountedProject,
  epochMs,
  instant,
  isCounted,
  quantile,
  rawAs,
} from '@vitthas/clickhouse'
import {
  type Bucket,
  type ComparedStats,
  type Dimension,
  DimensionSchema,
  type LayerTimes,
  type Points,
  type RequestFilter,
  type RequestsPage,
  type RequestsQuery,
  type Stats,
  type TimeSpent,
  type TraceSummary,
  type Traffic,
} from '@vitthas/contracts'
import type { TimeBuckets, Window } from '@vitthas/core'
import { previousWindow, slotOf } from './window'

const PAGE_SIZE = 25
/** With more than this the browser gets slower and nobody can see the difference. */
const MAX_POINTS = 20_000
export const TRACE_ID = /^[0-9a-f]{32}$/i

type Selection = RequestFilter & {
  service?: string
  /** What the requests are split by, when they are */
  by?: Dimension
  /** Also counts health checks. For a list that keeps them apart. */
  healthChecks?: boolean
}

/** Where each dimension is stored */
export const COLUMNS = {
  service: 'service',
  route: 'route_id',
  method: 'method',
  code: 'status_code',
  version: 'service_version',
  environment: 'environment',
  framework: 'framework',
} as const satisfies Record<Dimension, string>

/** These tell the parts of a system apart, so every call to a part counts and not only the one that came from outside. */
const PARTS: Dimension[] = ['service', 'route', 'version', 'framework']

/** Services that only run background jobs. */
async function workersOf({ query }: ClickHouse, projectId: string) {
  const services = await query
    .table('service_versions')
    .select(['service', rawAs<boolean, 'only_jobs'>('min(is_worker)', 'only_jobs')])
    .where('project_id', 'eq', projectId)
    .groupBy('service')
    .execute()
  return services.filter(({ only_jobs }) => only_jobs).map(({ service }) => service)
}

/** With a part of the system selected, every call to it counts. Otherwise only the calls that enter the system do. */
export const countsEveryCall = ({ by, ...only }: Selection) =>
  PARTS.some((part) => part === by || only[part] !== undefined)

/**
 * The requests that match the filters. The chart, the totals and the list all start here, so they always agree.
 *
 * Normally a request counts where it enters the system. With a part of the system selected, such as a service or route, every call to it counts, including calls from other services.
 * Background jobs are slow by nature and would hide slow HTTP requests, so they only show when selected, or when each service or route is shown on its own.
 * Health checks are fast, frequent and called by no user, so they only show with their route selected or when searching for a trace ID.
 */
export async function selectRequests(
  clickhouse: ClickHouse,
  { id, healthCheckPaths }: CountedProject,
  { status, q, by, healthChecks: wanted, ...only }: Selection,
  { from, to }: Window,
) {
  const { route } = only
  const healthChecks = wanted || !!route || TRACE_ID.test(q ?? '')
  const everyCall = countsEveryCall({ by, ...only })
  const jobs = !!route || by === 'route' || only.method === 'JOB'
  const workers = everyCall && !jobs ? await workersOf(clickhouse, id) : []
  return () => {
    let rows = clickhouse.query
      .table('requests')
      .where('project_id', 'eq', id)
      .where('start_time', 'gte', instant(from))
      .where('start_time', 'lt', instant(to))
    if (!everyCall) rows = rows.where('is_root', 'eq', true)
    if (!jobs)
      rows = rows.where((is) =>
        is.or([
          is.fn('notEquals', 'method', is.value('JOB')),
          ...workers.map((worker) => is.fn('equals', 'service', is.value(worker))),
        ]),
      )
    if (!healthChecks) rows = rows.where(isCounted(healthCheckPaths))
    for (const dimension of DimensionSchema.options) {
      const value = only[dimension]
      if (value !== undefined) rows = rows.where(COLUMNS[dimension], 'eq', value)
    }
    if (status === 'error') rows = rows.where('failed', 'eq', true)
    if (status === '4xx') rows = rows.where('status_code', 'gte', 400).where('status_code', 'lt', 500)
    if (status === 'ok') rows = rows.where('failed', 'eq', false).where('status_code', 'lt', 400)
    if (q)
      rows = rows.where((is) =>
        is.or([
          is.fn('startsWith', 'trace_id', is.value(q.toLowerCase())),
          is.fn(
            'greater',
            is.fn(
              'positionCaseInsensitiveUTF8',
              is.fn('concat', 'method', is.value(' '), 'route'),
              is.value(q),
            ),
            0,
          ),
        ]),
      )
    return rows
  }
}
export type Rows = Awaited<ReturnType<typeof selectRequests>>

export const STATS = [
  count('total'),
  count('failures', 'failed'),
  quantile(0.5, 'duration_ms', 'p50'),
  quantile(0.95, 'duration_ms', 'p95'),
  quantile(0.99, 'duration_ms', 'p99'),
] as const

type StatsRow = { total: number; failures: number; p50: number; p95: number; p99: number }

export const toStats = (row: StatsRow | undefined): Stats =>
  row?.total
    ? { count: row.total, p50: row.p50, p95: row.p95, p99: row.p99, errorRate: row.failures / row.total }
    : { count: 0, p50: 0, p95: 0, p99: 0, errorRate: 0 }

export async function statsOf(rows: Rows) {
  const [row] = await rows()
    .select([...STATS])
    .execute()
  return toStats(row)
}

/** The numbers of the selected requests, and of the same selection in the period before. */
export async function comparedStatsOf(
  clickhouse: ClickHouse,
  project: CountedProject,
  selection: Selection,
  window: Window,
): Promise<ComparedStats> {
  const earlier = previousWindow(window)
  const [stats, before, first] = await Promise.all([
    selectRequests(clickhouse, project, selection, window).then(statsOf),
    selectRequests(clickhouse, project, selection, earlier).then(statsOf),
    firstRequestAt(clickhouse, project.id),
  ])
  // A period from before the app was connected, or whose first part has expired, would make every number look like a rise
  const complete = first !== null && first <= earlier.from
  return { stats, previous: complete && before.count > 0 ? before : null }
}

/** Periods without requests need a bucket too. Otherwise the chart draws a line across the silence. */
export function everyBucket<Row extends { slot: number }, Filled>(
  found: Row[],
  { from, bucketMs, buckets }: TimeBuckets,
  fill: (row: Row | undefined) => Filled,
) {
  const bySlot = new Map(found.map((row) => [row.slot, row]))
  return Array.from({ length: buckets }, (_, slot) => ({
    ts: from + slot * bucketMs,
    ...fill(bySlot.get(slot)),
  }))
}

export const slot = (window: TimeBuckets) => rawAs<number, 'slot'>(slotOf('start_time', window), 'slot')

export async function bucketsOf(rows: Rows, window: TimeBuckets): Promise<Bucket[]> {
  const found = await rows()
    .select([slot(window), ...STATS])
    .groupBy('slot')
    .execute()
  return everyBucket(found, window, (row) => ({
    count: row?.total ?? 0,
    errors: row?.failures ?? 0,
    p50: row?.p50 ?? null,
    p95: row?.p95 ?? null,
    p99: row?.p99 ?? null,
  }))
}

const MINUTE = 60_000

/** Null when no answer says how big it was */
export const SENT_BYTES = rawAs<number | null, 'sent_bytes'>('sum(response_bytes)', 'sent_bytes')

export async function trafficOf(
  clickhouse: ClickHouse,
  project: CountedProject,
  selection: Selection,
  window: TimeBuckets,
): Promise<Traffic> {
  const [compared, rows] = await Promise.all([
    comparedStatsOf(clickhouse, project, selection, window),
    selectRequests(clickhouse, project, selection, window),
  ])
  const found = await rows()
    .select([
      slot(window),
      count('success', 'intDiv(status_code, 100) = 2'),
      count('redirect', 'intDiv(status_code, 100) = 3'),
      count('client_error', 'intDiv(status_code, 100) = 4'),
      count('server_error', 'intDiv(status_code, 100) = 5'),
      rawAs<number | null, 'received'>('sum(request_bytes)', 'received'),
      SENT_BYTES,
      count('measured', 'isNotNull(response_bytes)'),
    ])
    .groupBy('slot')
    .execute()
  return {
    ...compared,
    minutes: (window.to - window.from) / MINUTE,
    bucketMs: window.bucketMs,
    buckets: everyBucket(found, window, (row) => ({
      answers: {
        success: row?.success ?? 0,
        redirect: row?.redirect ?? 0,
        clientError: row?.client_error ?? 0,
        serverError: row?.server_error ?? 0,
      },
      transfer: {
        received: row?.received ?? 0,
        sent: row?.sent_bytes ?? 0,
        measured: row?.measured ?? 0,
      },
    })),
  }
}

export async function timeSpentOf(rows: Rows, window: TimeBuckets): Promise<TimeSpent> {
  const found = await rows()
    .select([
      slot(window),
      count('total'),
      rawAs<Record<string, number>, 'layer_times'>('sumMap(layers)', 'layer_times'),
    ])
    .groupBy('slot')
    .execute()
  return {
    bucketMs: window.bucketMs,
    buckets: everyBucket(found, window, (row) => ({
      count: row?.total ?? 0,
      layers: row ? averageLayers(row.layer_times, row.total) : {},
    })),
  }
}

/** When the first request was received that is still kept. Null without any. */
export async function firstRequestAt({ query }: ClickHouse, projectId: string): Promise<number | null> {
  const [first] = await query
    .table('requests')
    .select([epochMs('start_time', 'ts')])
    .where('project_id', 'eq', projectId)
    .orderBy('start_time')
    .limit(1)
    .execute()
  return first?.ts ?? null
}

/** Average time per request in each layer, from the totals of all requests. */
export const averageLayers = (sums: Record<string, number>, requests: number): LayerTimes =>
  Object.fromEntries(Object.entries(sums).map(([layer, sum]) => [layer, sum / requests]))

/**
 * With too many requests to draw, keep a random sample of all of them, and one of the failed and slowest, because people come to find those.
 * A few days of normal traffic already have more failed ones than fit, so nothing may be cut off by time.
 */
export async function pointsOf(rows: Rows): Promise<Points> {
  const [size] = await rows()
    .select([count('total'), count('failures', 'failed'), quantile(0.99, 'duration_ms', 'p99')])
    .execute()
  const total = size?.total ?? 0
  let selected = rows()
  if (total > MAX_POINTS) {
    const { failures, p99 } = size!
    selected = selected.where((is) => {
      const oneIn = (n: number) =>
        is.fn(
          'equals',
          is.fn('modulo', is.fn('cityHash64', 'trace_id'), is.value(Math.max(1, Math.ceil(n)))),
          0,
        )
      return is.or([
        oneIn(total / MAX_POINTS),
        is.and([
          is.or([
            is.fn('equals', 'failed', is.value(true)),
            is.fn('greaterOrEquals', 'duration_ms', is.value(p99)),
          ]),
          oneIn((failures + total / 100) / MAX_POINTS),
        ]),
      ])
    })
  }
  const found = await selected
    .select([
      'trace_id',
      epochMs('start_time', 'ts'),
      'duration_ms',
      'route_id',
      'failed',
      rawAs<number, 'draw'>('cityHash64(trace_id) % 1000003', 'draw'),
    ])
    // Many requests can be exactly as slow as p99. Then the limit cuts a random part, not the latest.
    .orderBy('draw')
    .limit(MAX_POINTS * 2)
    .execute()
  const routes = [...new Set(found.map((row) => row.route_id))]
  const indexOf = new Map(routes.map((id, index) => [id, index]))
  return {
    total,
    routes,
    id: found.map((row) => row.trace_id),
    ts: found.map((row) => row.ts),
    duration: found.map((row) => Math.round(row.duration_ms * 10) / 10),
    route: found.map((row) => indexOf.get(row.route_id)!),
    failed: found.map((row) => row.failed),
  }
}

/** The columns a TraceSummary needs. */
export const SUMMARY = [
  'trace_id',
  epochMs('start_time', 'ts'),
  'duration_ms',
  'service',
  'service_version',
  'route_id',
  'method',
  'route',
  'status_code',
  'failed',
  'layers',
  'fingerprint',
  'sampled',
] as const

type SummaryRow = {
  trace_id: string
  ts: number
  duration_ms: number
  service: string
  service_version: string
  route_id: string
  method: string
  route: string
  status_code: number
  failed: boolean
  layers: Record<string, number>
  fingerprint: string
  sampled: boolean
}

export const toSummary = (row: SummaryRow): TraceSummary => ({
  id: row.trace_id,
  ts: row.ts,
  duration: row.duration_ms,
  service: row.service,
  version: row.service_version,
  routeId: row.route_id,
  method: row.method,
  path: row.route,
  status: row.status_code || null,
  failed: row.failed,
  layers: row.layers as LayerTimes,
  fingerprint: row.fingerprint || null,
  sampled: row.sampled,
})

/** One trace passes several services. Shows where the request entered the system. Traces that have expired are left out. */
export async function tracesOf(
  { query }: ClickHouse,
  projectId: string,
  ids: string[],
): Promise<TraceSummary[]> {
  const rows = await query
    .table('requests')
    .select([...SUMMARY])
    .where('project_id', 'eq', projectId)
    .where('trace_id', 'in', ids)
    .orderBy('is_root', 'DESC')
    .orderBy('start_time')
    .execute()
  const entryOf = Map.groupBy(rows, (row) => row.trace_id)
  return ids.flatMap((id) => entryOf.get(id)?.slice(0, 1).map(toSummary) ?? [])
}

type Slice = Pick<RequestsQuery, 'sort' | 'order'> & { limit: number; offset?: number }

export async function summariesOf(
  rows: Rows,
  { sort, order, limit, offset = 0 }: Slice,
): Promise<TraceSummary[]> {
  const found = await rows()
    .select([...SUMMARY])
    .orderBy(sort === 'duration' ? 'duration_ms' : 'start_time', order === 'asc' ? 'ASC' : 'DESC')
    .limit(limit)
    .offset(offset)
    .execute()
  return found.map(toSummary)
}

export async function pageOf(
  rows: Rows,
  { page: requested, sort, order, min, max }: RequestsQuery,
): Promise<RequestsPage> {
  const matching = () => {
    let selected = rows()
    if (min !== undefined) selected = selected.where('duration_ms', 'gte', min)
    if (max !== undefined) selected = selected.where('duration_ms', 'lte', max)
    return selected
  }
  const [size] = await matching()
    .select([count('total')])
    .execute()
  const total = size?.total ?? 0
  // Requests can expire while the page is open, so go back to the last page that still exists
  const page = Math.min(requested, Math.max(1, Math.ceil(total / PAGE_SIZE)))
  const items = await summariesOf(matching, { sort, order, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })
  return { total, page, pageSize: PAGE_SIZE, items }
}

import {
  type ClickHouse,
  count,
  type CountedProject,
  epochMs,
  instant,
  isCounted,
  isHealthCheck,
  quantile,
  rawAs,
  SUCCEEDED,
} from '@vittas/clickhouse'
import {
  type Bucket,
  type ComparedStats,
  type Dimension,
  DimensionSchema,
  type LayerTimes,
  type PeriodStats,
  type Points,
  type RequestFilter,
  type RequestsPage,
  type RequestsQuery,
  type Stats,
  type TimeSpent,
  type TraceSummary,
  type Traffic,
} from '@vittas/contracts'
import type { TimeBuckets, Window } from '@vittas/core'
import { workersIn } from './catalog'
import { previousWindow, slotOf } from './window'

const PAGE_SIZE = 25
/** With more than this the browser gets slower and nobody can see the difference. */
const MAX_POINTS = 20_000
export const TRACE_ID = /^[0-9a-f]{32}$/i
/** Words such as `ad` and `feed` could start a trace ID too, so a few characters are not enough */
const TRACE_ID_START = /^[0-9a-f]{8,32}$/i

type Selection = RequestFilter & {
  environment?: string
  service?: string
  /** What the requests are split by, when they are */
  by?: Dimension
  /** Left out by default. `too` counts them as well, for a list that keeps them apart, and `only` counts nothing else. */
  healthChecks?: 'too' | 'only'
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

/** With a part of the system selected, every call to it counts. Otherwise only the calls that enter the system do. */
export const countsEveryCall = ({ by, ...only }: Selection) =>
  PARTS.some((part) => part === by || only[part] !== undefined)

/**
 * The requests that match the filters. The chart, the totals and the list all start here, so they always agree.
 *
 * Normally a request counts where it enters the system. With a part of the system selected, such as a service or route, every call to it counts, including calls from other services.
 * Background jobs are slow by nature and would hide slow HTTP requests. They only show when selected, when each route is shown on its own, or in a service that does nothing else.
 * Health checks are fast, frequent and called by no user, so they only show with their route selected.
 * The ID of a trace finds it, whatever it is.
 */
export async function selectRequests(
  clickhouse: ClickHouse,
  project: CountedProject,
  { status, q, by, healthChecks, ...only }: Selection,
  { from, to }: Window,
) {
  const { id, healthCheckPaths } = project
  const { route } = only
  const oneTrace = TRACE_ID.test(q ?? '')
  const everyCall = countsEveryCall({ by, ...only })
  const jobs = !!route || oneTrace || by === 'route' || only.method === 'JOB'
  const workers = !jobs && (only.service || by === 'service') ? await workersIn(clickhouse, [project]) : []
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
          ...workers.map(({ service }) => is.fn('equals', 'service', is.value(service))),
        ]),
      )
    if (healthChecks === 'only') rows = rows.where(isHealthCheck(healthCheckPaths))
    else if (!healthChecks && !route && !oneTrace) rows = rows.where(isCounted(healthCheckPaths))
    for (const dimension of DimensionSchema.options) {
      const value = only[dimension]
      if (value !== undefined) rows = rows.where(COLUMNS[dimension], 'eq', value)
    }
    if (status === 'error') rows = rows.where('failed', 'eq', true)
    if (status === '4xx') rows = rows.where('status_code', 'gte', 400).where('status_code', 'lt', 500)
    if (status === 'ok') rows = rows.where((is) => is.raw(SUCCEEDED))
    if (q)
      rows = rows.where((is) =>
        is.or([
          ...(TRACE_ID_START.test(q) ? [is.fn('startsWith', 'trace_id', is.value(q.toLowerCase()))] : []),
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

/** ClickHouse works out the same expression only once, so all three come from one digest */
const PERCENTILES = 'quantilesTDigest(0.5, 0.95, 0.99)(duration_ms)'

export const STATS = [
  count('total'),
  count('failures', 'failed'),
  rawAs<number, 'p50'>(`${PERCENTILES}[1]`, 'p50'),
  rawAs<number, 'p95'>(`${PERCENTILES}[2]`, 'p95'),
  rawAs<number, 'p99'>(`${PERCENTILES}[3]`, 'p99'),
] as const

type StatsRow = { total: number; failures: number; p50: number; p95: number; p99: number }

/** For a group of requests, which has at least one */
export const toStats = ({ total, failures, p50, p95, p99 }: StatsRow): Stats => ({
  count: total,
  p50,
  p95,
  p99,
  errorRate: failures / total,
})

export const NO_REQUESTS: PeriodStats = { count: 0, p50: null, p95: null, p99: null, errorRate: null }

/** Null without requests */
export async function statsOf(rows: Rows): Promise<Stats | null> {
  const [row] = await rows()
    .select([...STATS])
    .execute()
  return row?.total ? toStats(row) : null
}

/** The numbers of the selected requests, and of the same selection in the period before. */
export async function comparedStatsOf(
  clickhouse: ClickHouse,
  project: CountedProject,
  selection: Selection,
  window: Window,
): Promise<ComparedStats> {
  const earlier = previousWindow(window)
  const [now, before, first] = await Promise.all([
    selectRequests(clickhouse, project, selection, window).then(statsOf),
    selectRequests(clickhouse, project, selection, earlier).then(statsOf),
    firstRequestAt(clickhouse, project.id),
  ])
  // A period from before the app was connected, or whose first part has expired, would make every number look like a rise
  const complete = first !== null && first <= earlier.from
  return { stats: now ?? NO_REQUESTS, previous: complete ? before : null }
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
 * With too many requests to draw, keep a random sample. The failed and slowest get one of their own, because people come to find those.
 * A few days of normal traffic already have more failed ones than fit, so nothing may be cut off by time.
 */
export async function pointsOf(rows: Rows): Promise<Points> {
  const [size] = await rows()
    .select([count('total'), count('failures', 'failed'), quantile(0.99, 'duration_ms', 'p99')])
    .execute()
  const { total, failures, p99 } = size!
  const oneIn = (requests: number) => Math.max(1, Math.ceil(requests / MAX_POINTS))
  const standsFor =
    total > MAX_POINTS
      ? `if(failed OR duration_ms >= ${p99}, ${oneIn(failures + total / 100)}, ${oneIn(total)})`
      : '1'
  const found = await rows()
    .where((is) => is.raw(`cityHash64(trace_id) % ${standsFor} = 0`))
    .select([
      'trace_id',
      epochMs('start_time', 'ts'),
      'duration_ms',
      'route_id',
      'failed',
      rawAs<number, 'stands_for'>(standsFor, 'stands_for'),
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
    standsFor: found.map((row) => row.stands_for),
  }
}

/** The columns a TraceSummary needs. */
export const SUMMARY = [
  'trace_id',
  epochMs('start_time', 'ts'),
  'duration_ms',
  'stream_ms',
  'service',
  'environment',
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
  stream_ms: number | null
  service: string
  environment: string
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
  openFor: row.stream_ms,
  service: row.service,
  environment: row.environment,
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

/** The traces with a request or a job in them, which are the ones that have a page */
export async function openTracesAmong(
  { query }: ClickHouse,
  projectId: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = await query
    .table('requests')
    .select(['trace_id'])
    .where('project_id', 'eq', projectId)
    .where('trace_id', 'in', ids)
    .groupBy('trace_id')
    .execute()
  return new Set(rows.map((row) => row.trace_id))
}

type Slice = Pick<RequestsQuery, 'sort' | 'order'> & { limit: number; offset?: number }

export async function summariesOf(
  rows: Rows,
  { sort, order, limit, offset = 0 }: Slice,
): Promise<TraceSummary[]> {
  const direction = order === 'asc' ? 'ASC' : 'DESC'
  const all = rows().select([...SUMMARY])
  // Many requests take equally long, and each one belongs on one page only
  const sorted =
    sort === 'duration'
      ? all.orderBy('duration_ms', direction).orderBy('trace_id').orderBy('span_id')
      : all.orderBy('start_time', direction)
  const found = await sorted.limit(limit).offset(offset).execute()
  return found.map(toSummary)
}

export async function pageOf(
  rows: Rows,
  { page: requested, sort, order, min, max }: RequestsQuery,
  pageSize = PAGE_SIZE,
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
  const page = Math.min(requested, Math.max(1, Math.ceil(total / pageSize)))
  const items = await summariesOf(matching, { sort, order, limit: pageSize, offset: (page - 1) * pageSize })
  return { total, page, pageSize, items }
}

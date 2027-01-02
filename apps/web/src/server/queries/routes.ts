import {
  type ClickHouse,
  count,
  type CountedProject,
  healthChecksOf,
  isCounted,
  isHealthCheck,
  longList,
  quantile,
  rawAs,
} from '@vittas/clickhouse'
import {
  type RequestFilter,
  type RouteDetail,
  type RouteGroup,
  RouteGroupSchema,
  type Routes,
  type RoutesQuery,
  type RouteStats,
  type ScopeQuery,
} from '@vittas/contracts'
import { completeBars, type TimeBuckets, type Window, windowOf } from '@vittas/core'
import {
  countsEveryCall,
  NO_REQUESTS,
  type Rows,
  selectRequests,
  SENT_BYTES,
  STATS,
  summariesOf,
  toStats,
  workIn,
} from './requests'
import { NO_TIME, timeByLayer } from './time-by-layer'
import { slotOf } from './window'

/** How many examples a route page shows. The Requests page has them all. */
const EXAMPLES = 6

/** Nobody reads a longer list. What is not in it is one search away. */
const MAX_ROUTES = 100

type Selection = RequestFilter & Omit<ScopeQuery, 'range'>

/** Counts every call to a route, including calls from other services and background jobs, so it matches what opens on click. */
const callsTo = (clickhouse: ClickHouse, project: CountedProject, selection: Selection, window: Window) =>
  selectRequests(clickhouse, project, { ...selection, by: 'route', healthChecks: 'too' }, window)

const NAME = ['route_id', 'service', 'method', 'route'] as const

const SORTED_BY = {
  count: 'total',
  errorRate: 'failure_rate',
  p50: 'p50',
  p95: 'p95',
  p99: 'p99',
  sentBytes: 'sent_bytes',
} as const satisfies Record<RoutesQuery['sort'], string>

type Top = Pick<RoutesQuery, 'sort' | 'order'> & {
  limit: number
  /** Leaves out routes by all of their requests, in SQL */
  having?: string
}

/** The first routes by one of their numbers. What takes more work, such as their trend, is only done for those. */
async function statsIn(
  clickhouse: ClickHouse,
  rows: Rows,
  window: TimeBuckets,
  { sort, order, limit, having = 'true' }: Top,
): Promise<RouteStats[]> {
  const found = await rows()
    .select([
      ...NAME,
      rawAs<string, 'latest_framework'>('argMax(framework, start_time)', 'latest_framework'),
      SENT_BYTES,
      count('streams', 'isNotNull(stream_ms)'),
      quantile(0.5, 'stream_ms', 'typical_stream'),
      rawAs<number | null, 'longest_stream'>('max(stream_ms)', 'longest_stream'),
      rawAs<number, 'failure_rate'>('failures / total', 'failure_rate'),
      ...STATS,
    ])
    .groupBy([...NAME])
    .havingRaw(having)
    .orderBy(SORTED_BY[sort], order === 'asc' ? 'ASC' : 'DESC')
    .orderBy('total', 'DESC')
    .orderBy('route_id')
    .limit(limit)
    .execute()
  const ids = found.map((row) => row.route_id)
  const ofThese = () => rows().where(longList('route_id', 'in', ids))
  const [trendOf, layersOf] = await Promise.all([
    trends(ofThese, window),
    timeByLayer(clickhouse, ofThese, { by: 'route_id' }),
  ])
  return found.map((row) => ({
    ...toStats(row),
    id: row.route_id,
    method: row.method,
    path: row.route,
    service: row.service,
    framework: row.latest_framework,
    layers: layersOf(row.route_id, toStats(row)),
    trend: trendOf(row.route_id),
    sentBytes: row.sent_bytes,
    streams: row.streams
      ? { count: row.streams, p50: row.typical_stream!, longest: row.longest_stream! }
      : null,
  }))
}

/** The p95 of each route over time */
async function trends(rows: Rows, window: TimeBuckets) {
  const found = await rows()
    .select([
      'route_id',
      rawAs<(number | null)[], 'trend'>(
        `arrayMap(estimate -> 0 - estimate, quantileDDResample(0.01, 0.05, 0, ${window.buckets}, 1)(-duration_ms, ${slotOf('start_time', window)}))`,
        'trend',
      ),
    ])
    .groupBy('route_id')
    .execute()
  const trendOf = new Map(found.map((row) => [row.route_id, row.trend.slice(0, completeBars(window))]))
  return (id: string) => trendOf.get(id) ?? []
}

/** The most important routes of one list, and how long every list is */
export async function listRoutes(
  clickhouse: ClickHouse,
  project: CountedProject,
  { range, list, sort, order, ...selection }: RoutesQuery,
  limit = MAX_ROUTES,
): Promise<Routes> {
  const window = windowOf(range)
  const [calls, work] = await Promise.all([
    callsTo(clickhouse, project, selection, window),
    workIn(clickhouse, project, selection, window),
  ])
  const counted = () => calls().where(isCounted(project.healthCheckPaths))
  // With a part of the system selected, every call to it is in the numbers, and then no route is apart
  const isEntered = countsEveryCall(selection) ? 'true' : "countIf(is_root) > 0 OR any(method) = 'JOB'"
  const lists: Record<RouteGroup, { rows: Rows; having?: string }> = {
    routes: {
      rows:
        work === 'both' ? counted : () => counted().where('method', work === 'jobs' ? 'eq' : 'neq', 'JOB'),
      having: isEntered,
    },
    internal: { rows: counted, having: `NOT (${isEntered})` },
    healthChecks: { rows: () => calls().where(isHealthCheck(project.healthCheckPaths)) },
  }
  const howMany = async ({ rows, having = 'true' }: (typeof lists)[RouteGroup]) => {
    const routes = rows().select(['route_id']).groupBy('route_id').havingRaw(having)
    const [found] = await clickhouse.query
      .from(routes)
      .select([count('total')])
      .execute()
    return found?.total ?? 0
  }
  const { rows, having } = lists[list]
  const [routes, ...counts] = await Promise.all([
    statsIn(clickhouse, rows, window, { sort, order, having, limit }),
    ...RouteGroupSchema.options.map((name) => howMany(lists[name])),
  ])
  const [all = 0, internal = 0, healthChecks = 0] = counts
  return { routes, counts: { routes: all, internal, healthChecks } }
}

/** A route that has been seen before but had no calls in the selected range. */
async function quietRoute(
  { query }: ClickHouse,
  projectId: string,
  route: string,
): Promise<Omit<RouteDetail['route'], 'healthCheck'> | null> {
  const [known] = await query
    .table('request_stats_1m')
    .select(['service', 'framework', 'method', 'route'])
    .where('project_id', 'eq', projectId)
    .where('route_id', 'eq', route)
    .orderBy('minute', 'DESC')
    .limit(1)
    .execute()
  if (!known) return null
  const { service, framework, method, route: path } = known
  return {
    ...NO_REQUESTS,
    id: route,
    method,
    path,
    service,
    framework,
    layers: NO_TIME,
    trend: [],
    sentBytes: null,
    streams: null,
  }
}

export async function routeDetailOf(
  clickhouse: ClickHouse,
  project: CountedProject,
  routeId: string,
  { range, environment }: Pick<ScopeQuery, 'range' | 'environment'>,
): Promise<RouteDetail | null> {
  const window = windowOf(range)
  const selection = { environment, route: routeId }
  const [[active], [healthCheck], all, failures] = await Promise.all([
    callsTo(clickhouse, project, selection, window).then((rows) =>
      statsIn(clickhouse, rows, window, { sort: 'count', order: 'desc', limit: 1 }),
    ),
    healthChecksOf(clickhouse, project, { route: routeId }),
    selectRequests(clickhouse, project, selection, window),
    selectRequests(clickhouse, project, { ...selection, status: 'error' }, window),
  ])
  const route = active ?? (await quietRoute(clickhouse, project.id, routeId))
  if (!route) return null
  const [slowest, failed] = await Promise.all([
    summariesOf(all, { sort: 'duration', order: 'desc', limit: EXAMPLES }),
    summariesOf(failures, { sort: 'time', order: 'desc', limit: EXAMPLES }),
  ])
  return { route: { ...route, healthCheck: !!healthCheck }, slowest, failed }
}

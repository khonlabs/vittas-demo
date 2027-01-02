import { type ClickHouse, count, type CountedProject, healthChecksOf, rawAs } from '@vittas/clickhouse'
import type { RequestFilter, RouteDetail, RouteStats, ScopeQuery, TimelineQuery } from '@vittas/contracts'
import { type TimeBuckets, windowOf } from '@vittas/core'
import {
  averageLayers,
  countsEveryCall,
  NO_REQUESTS,
  selectRequests,
  SENT_BYTES,
  STATS,
  summariesOf,
  toStats,
} from './requests'
import { slotOf } from './window'

/** How many examples a route page shows. The Requests page has them all. */
const EXAMPLES = 6

type Selection = RequestFilter & Omit<ScopeQuery, 'range'>

/** Counts every call to a route, including calls from other services and background jobs, so it matches what opens on click. */
async function statsIn(
  clickhouse: ClickHouse,
  project: CountedProject,
  selection: Selection,
  window: TimeBuckets,
): Promise<Omit<RouteStats, 'healthCheck'>[]> {
  const rows = await selectRequests(
    clickhouse,
    project,
    { ...selection, by: 'route', healthChecks: 'too' },
    window,
  )
  const found = await rows()
    .select([
      'route_id',
      'service',
      'method',
      'route',
      rawAs<string, 'latest_framework'>('argMax(framework, start_time)', 'latest_framework'),
      rawAs<Record<string, number>, 'layer_times'>('sumMap(layers)', 'layer_times'),
      rawAs<(number | null)[], 'trend'>(
        `quantileTDigestResample(0.95, 0, ${window.buckets}, 1)(duration_ms, ${slotOf('start_time', window)})`,
        'trend',
      ),
      count('entries', 'is_root'),
      SENT_BYTES,
      count('streams', 'isNotNull(stream_ms)'),
      rawAs<number | null, 'typical_stream'>('quantileTDigest(0.5)(stream_ms)', 'typical_stream'),
      rawAs<number | null, 'longest_stream'>('max(stream_ms)', 'longest_stream'),
      ...STATS,
    ])
    .groupBy(['route_id', 'service', 'method', 'route'])
    .orderBy('route_id')
    .execute()
  return found.map((row) => ({
    ...toStats(row),
    id: row.route_id,
    method: row.method,
    path: row.route,
    service: row.service,
    framework: row.latest_framework,
    layers: averageLayers(row.layer_times, row.total),
    trend: row.trend,
    sentBytes: row.sent_bytes,
    streams: row.streams
      ? { count: row.streams, p50: row.typical_stream!, longest: row.longest_stream! }
      : null,
    // A job is always called by something, but its requests are not counted anywhere else
    internal: !countsEveryCall(selection) && row.entries === 0 && row.method !== 'JOB',
  }))
}

export async function listRoutes(
  clickhouse: ClickHouse,
  project: CountedProject,
  { range, ...selection }: TimelineQuery,
): Promise<RouteStats[]> {
  const window = windowOf(range)
  const { environment, service } = selection
  const [routes, healthChecks] = await Promise.all([
    statsIn(clickhouse, project, selection, window),
    healthChecksOf(clickhouse, project, { from: window.from, to: window.to, environment, service }),
  ])
  const isHealthCheck = new Set(healthChecks.map(({ id }) => id))
  return routes.map((route) => ({ ...route, healthCheck: isHealthCheck.has(route.id) }))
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
    layers: {},
    trend: [],
    sentBytes: null,
    streams: null,
    internal: false,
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
    statsIn(clickhouse, project, selection, window),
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

import { type ClickHouse, compiled, type CountedProject, healthCheckPattern, param } from '@vittas/clickhouse'
import type { LevelCondition, TrafficCondition } from '@vittas/contracts'
import { type AlertPoint, downAt, readingOf, readingOfDown, UPTIME_STALE_MS } from '@vittas/core'
import { type Database, schema } from '@vittas/postgres'
import { and, asc, eq, gte, lt } from 'drizzle-orm'

const { uptimeCheck, uptimeResult } = schema

const MINUTE = 60_000
/** By then a request that ended has arrived, also one that called another service. See ADR 0011. */
const ARRIVES_WITHIN_MS = 15_000

export type AlertStores = { clickhouse: ClickHouse; postgres: Database }

/** The moments that need a value, each at the start of a minute, including from and to */
export type Moments = { from: number; to: number; stepMinutes: number }

export const startOfMinute = (ts: number) => Math.floor(ts / MINUTE) * MINUTE

/**
 * The last minute to evaluate. While requests of a minute still arrive, its value moves, and an alert would be about
 * something that turns out not to be true. Whether an address is up doesn't depend on what else arrives.
 */
export const latestMinute = ({ metric }: LevelCondition, now: number) =>
  metric === 'down' ? startOfMinute(now) : startOfMinute(now - ARRIVES_WITHIN_MS) - MINUTE

const momentsOf = ({ from, to, stepMinutes }: Moments) =>
  Array.from(
    { length: Math.floor((to - from) / (stepMinutes * MINUTE)) + 1 },
    (_, index) => from + index * stepMinutes * MINUTE,
  )

type WindowRow = { moment: number; requests: number; affected: number; p95: number | null }

/**
 * The value at a minute covers that minute and the ones before it until the window is full. Requests are counted once for each minute,
 * and the windows are put together from those.
 * "All routes" counts requests where they enter the system and leaves out background jobs and health checks, like the numbers on the overview.
 */
const windowsOf = (
  { query }: ClickHouse,
  { id, healthCheckPaths }: CountedProject,
  { metric, threshold, environment, routeId, windowMinutes }: TrafficCondition,
  { from, to, stepMinutes }: Moments,
) =>
  query.query<WindowRow>(compiled`
    SELECT
      toInt64(moment) * 1000 AS moment,
      sum(minute_requests) AS requests,
      sum(minute_affected) AS affected,
      clamp(0 - quantileDDMerge(0.01, 0.05)(minute_negated), min(minute_fastest), max(minute_slowest)) AS p95
    FROM (
      SELECT
        toUnixTimestamp(toStartOfMinute(start_time)) AS at,
        count() AS minute_requests,
        countIf(if(${param('String', metric)} = 'p95', duration_ms > ${param('Float64', threshold)}, failed)) AS minute_affected,
        -- Putting these together takes most of the time, so only when the rule is about them
        quantileDDStateIf(0.01, 0.05)(-duration_ms, ${param('String', metric)} = 'p95') AS minute_negated,
        min(duration_ms) AS minute_fastest,
        max(duration_ms) AS minute_slowest
      FROM requests
      WHERE project_id = ${param('UUID', id)}
        AND start_time >= fromUnixTimestamp64Milli(${param('Int64', from - (windowMinutes - 1) * MINUTE)})
        AND start_time < fromUnixTimestamp64Milli(${param('Int64', to + MINUTE)})
        AND (${param('String', environment ?? '')} = '' OR environment = ${param('String', environment ?? '')})
        AND if(
          ${param('String', routeId ?? '')} = '',
          is_root AND method != 'JOB' AND NOT match(lower(route), ${param('String', healthCheckPattern(healthCheckPaths))}),
          route_id = ${param('String', routeId ?? '')}
        )
      GROUP BY at
    )
    ARRAY JOIN arrayFilter(
      moment -> moment >= at AND moment < at + ${param('UInt32', windowMinutes * 60)},
      range(
        ${param('UInt32', from / 1000)},
        ${param('UInt32', to / 1000 + 1)},
        ${param('UInt32', stepMinutes * 60)}
      )
    ) AS moment
    GROUP BY moment
  `)

/** What a rule about requests sees at each moment, oldest first */
export async function measureTraffic(
  { clickhouse }: Pick<AlertStores, 'clickhouse'>,
  project: CountedProject,
  condition: TrafficCondition,
  range: Moments,
): Promise<AlertPoint[]> {
  const windows = await windowsOf(clickhouse, project, condition, range)
  const at = new Map(windows.map((row) => [row.moment, row]))
  return momentsOf(range).map((ts) => {
    const window = at.get(ts)
    return { ts, reading: window ? readingOf(condition, window) : null }
  })
}

/** Whether each address of a project was down at each moment, by the ID of its check. An address that was never checked is not in it. */
export async function measureDown(
  { postgres }: Pick<AlertStores, 'postgres'>,
  projectId: string,
  range: Moments,
  checkId?: string,
): Promise<Map<string, AlertPoint[]>> {
  const rows = await postgres
    .select({ checkId: uptimeResult.checkId, checkedAt: uptimeResult.checkedAt, up: uptimeResult.up })
    .from(uptimeResult)
    .innerJoin(uptimeCheck, eq(uptimeCheck.id, uptimeResult.checkId))
    .where(
      and(
        eq(uptimeCheck.projectId, projectId),
        checkId === undefined ? undefined : eq(uptimeCheck.id, checkId),
        gte(uptimeResult.checkedAt, new Date(range.from - UPTIME_STALE_MS)),
        lt(uptimeResult.checkedAt, new Date(range.to + MINUTE)),
      ),
    )
    .orderBy(asc(uptimeResult.checkedAt))
  const moments = momentsOf(range)
  const results = Map.groupBy(
    rows.map((row) => ({ ...row, checkedAt: row.checkedAt.getTime() })),
    (row) => row.checkId,
  )
  return new Map([...results].map(([id, own]) => [id, downAt(moments, own)]))
}

/** What a rule about a level sees at each moment in a whole project. For uptime that is how many addresses are down. */
export async function measureLevel(
  stores: AlertStores,
  project: CountedProject,
  condition: LevelCondition,
  range: Moments,
): Promise<AlertPoint[]> {
  if (condition.metric !== 'down') return measureTraffic(stores, project, condition, range)
  const addresses = [...(await measureDown(stores, project.id, range)).values()]
  return momentsOf(range).map((ts, moment) => {
    const known = addresses.flatMap((points) => points[moment]!.reading ?? [])
    const down = known.filter(({ verdict }) => verdict === 'above').length
    return { ts, reading: known.length > 0 ? readingOfDown(down) : null }
  })
}

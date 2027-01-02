import {
  type ClickHouse,
  compiled,
  count,
  type CountedProject,
  healthCheckPattern,
  instant,
  param,
  selectErrorGroups,
} from '@vittas/clickhouse'
import type {
  AlertDeploy,
  AlertError,
  AlertIncident,
  AlertTraffic,
  Deploy,
  TrafficCondition,
} from '@vittas/contracts'
import { errorTitle, RECOVER_AFTER_MS, routeLabel } from '@vittas/core'
import { type Database, fingerprintsOfIssues, listDeployments } from '@vittas/postgres'
import { type AlertStores, measureTraffic } from './measure'

/*
 * What was going on around an incident. The worker saves it with the message, so people see what broke
 * and where without opening Vittas first.
 */

const MINUTE = 60_000
/** As many as fit next to each other in an email on a phone */
const POINTS = 30
const ROUTES = 5
const DEPLOYS = 3
const FREQUENT_ERRORS = 3
/** One error can have several fingerprints, so the most frequent error is not always the most frequent fingerprint */
const COUNTED_FINGERPRINTS = 1000
const CHECKS = 30

type Period = { from: number; to: number }

/** From twice the window before the incident until `now`, or until it was clear that it is over */
async function seriesOf(
  stores: AlertStores,
  project: CountedProject,
  condition: TrafficCondition,
  { start, end }: AlertIncident,
  now: number,
) {
  const to = end === null ? now : Math.min(now, end + RECOVER_AFTER_MS)
  const minutes = (to - start) / MINUTE + 2 * condition.windowMinutes
  const stepMinutes = Math.ceil(minutes / (POINTS - 1))
  const from = to - (POINTS - 1) * stepMinutes * MINUTE
  const points = await measureTraffic(stores, project, condition, { from, to, stepMinutes })
  return points.map(({ ts, reading }) => ({ ts, value: reading?.value ?? null }))
}

type RouteRow = {
  route_id: string
  service: string
  method: string
  route: string
  total: number
  affected: number
  p95: number
}

/** Counts the same requests as `measureTraffic` */
const affectedRoutes = (
  { query }: ClickHouse,
  { id, healthCheckPaths }: CountedProject,
  { metric, threshold, environment, routeId }: TrafficCondition,
  { from, to }: Period,
) =>
  query.query<RouteRow>(compiled`
    SELECT
      route_id,
      service,
      method,
      route,
      count() AS total,
      countIf(if(${param('String', metric)} = 'p95', duration_ms > ${param('Float64', threshold)}, failed)) AS affected,
      clamp(0 - quantileDD(0.01, 0.05)(-duration_ms), min(duration_ms), max(duration_ms)) AS p95
    FROM requests
    WHERE project_id = ${param('UUID', id)}
      AND start_time >= fromUnixTimestamp64Milli(${param('Int64', from)})
      AND start_time < fromUnixTimestamp64Milli(${param('Int64', to)})
      AND (${param('String', environment ?? '')} = '' OR environment = ${param('String', environment ?? '')})
      AND if(
        ${param('String', routeId ?? '')} = '',
        is_root AND method != 'JOB' AND NOT match(lower(route), ${param('String', healthCheckPattern(healthCheckPaths))}),
        route_id = ${param('String', routeId ?? '')}
      )
    GROUP BY route_id, service, method, route
    ORDER BY affected DESC, total DESC
  `)

const sumOf = <Row>(rows: Row[], value: (row: Row) => number) =>
  rows.reduce((sum, row) => sum + value(row), 0)

/** How the value moved until the minute `now`, and which routes pushed it over the limit during the incident */
export async function trafficOf(
  stores: AlertStores,
  project: CountedProject,
  condition: TrafficCondition,
  incident: AlertIncident,
  { now, ...period }: Period & { now: number },
): Promise<AlertTraffic> {
  const [series, rows] = await Promise.all([
    seriesOf(stores, project, condition, incident, now),
    affectedRoutes(stores.clickhouse, project, condition, period),
  ])
  return {
    series,
    requests: sumOf(rows, (row) => row.total),
    affected: sumOf(rows, (row) => row.affected),
    routes: rows
      .filter((row) => row.affected > 0)
      .slice(0, ROUTES)
      .map((row) => ({
        id: row.route_id,
        name: routeLabel({ method: row.method, path: row.route }),
        service: row.service,
        requests: row.total,
        affected: row.affected,
        value: condition.metric === 'p95' ? row.p95 : (row.affected / row.total) * 100,
      })),
  }
}

export const toAlertDeploy = (deploy: Deploy): AlertDeploy => {
  const { id, service, environment, version, previousVersion, ts, message, author } = deploy
  return { id, service, environment, version, previousVersion, ts, message, author }
}

/** The deploys during a period, newest first. Without an environment, the ones to all of them. */
export async function deploysDuring(
  postgres: Database,
  projectId: string,
  { environment, ...period }: Period & { environment: string | null },
) {
  const deploys = await listDeployments(postgres, projectId, {
    ...period,
    environment: environment ?? undefined,
    limit: DEPLOYS,
  })
  return deploys.map(toAlertDeploy)
}

/** The errors behind most of the failures of a period, the most frequent first */
export async function errorsDuring(
  { clickhouse: { query }, postgres }: AlertStores,
  projectId: string,
  { from, to, environment, routeId }: Period & Pick<TrafficCondition, 'environment' | 'routeId'>,
): Promise<AlertError[]> {
  let occurrences = query
    .table('exceptions')
    .where('project_id', 'eq', projectId)
    .where('time', 'gte', instant(from))
    .where('time', 'lt', instant(to))
  if (environment) occurrences = occurrences.where('environment', 'eq', environment)
  if (routeId) occurrences = occurrences.where('route_id', 'eq', routeId)
  const counted = await occurrences
    .select(['fingerprint', count('total')])
    .groupBy('fingerprint')
    .orderBy('total', 'DESC')
    .limit(COUNTED_FINGERPRINTS)
    .execute()
  if (counted.length === 0) return []
  const errorOf = await fingerprintsOfIssues(
    postgres,
    projectId,
    counted.map(({ fingerprint }) => fingerprint),
  )
  const found = [...Map.groupBy(counted, ({ fingerprint }) => errorOf(fingerprint))]
    // The most frequent fingerprint comes first, and is the one that has an example for certain
    .map(([ofIssue, same]) => ({
      ofIssue,
      fingerprint: same[0]!.fingerprint,
      total: sumOf(same, (row) => row.total),
    }))
    .sort((a, b) => b.total - a.total)
    .slice(0, FREQUENT_ERRORS)

  const groups = await selectErrorGroups(query)
    .where('project_id', 'eq', projectId)
    .where(
      'fingerprint',
      'in',
      found.map(({ fingerprint }) => fingerprint),
    )
    .execute()
  const latestOf = new Map(groups.map((group) => [group.fingerprint, group.latest_occurrence]))
  return found.map(({ ofIssue, fingerprint, total }) => {
    const { type, message, service, service_version, environment, method, route } = latestOf.get(fingerprint)!
    return {
      fingerprint: ofIssue,
      title: errorTitle({ type, message }),
      service,
      version: service_version,
      environment,
      route: route ? routeLabel({ method, path: route }) : null,
      count: total,
    }
  })
}

/** How the latest checks of an address went, oldest first */
export async function checksBefore(postgres: Database, checkId: string, to: number) {
  const checks = await postgres.query.uptimeResult.findMany({
    columns: { checkedAt: true, up: true },
    where: { checkId, checkedAt: { lt: new Date(to) } },
    orderBy: { checkedAt: 'desc' },
    limit: CHECKS,
  })
  return checks.map(({ checkedAt, up }) => ({ ts: checkedAt.getTime(), up })).reverse()
}

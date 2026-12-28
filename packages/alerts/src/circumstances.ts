import {
  type ClickHouse,
  compiled,
  count,
  type CountedProject,
  healthCheckPattern,
  instant,
  longList,
  param,
  rawAs,
  selectErrorGroups,
} from '@vittas/clickhouse'
import type {
  AlertCondition,
  AlertDeploy,
  AlertError,
  AlertIncident,
  AlertTraffic,
  Deploy,
  StackFrame,
} from '@vittas/contracts'
import { batchesOf, errorTitle, framesInApp, RECOVER_AFTER_MS, routeLabel } from '@vittas/core'
import { type Database, listDeployments } from '@vittas/postgres'
import { type AlertStores, measureAlert, startOfMinute } from './measure'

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
const CHECKS = 30

type Period = { from: number; to: number }

/** From twice the window before the incident until now, or until it was clear that it is over */
function seriesOf(
  stores: AlertStores,
  project: CountedProject,
  condition: AlertCondition,
  { start, end }: AlertIncident,
) {
  const now = Date.now()
  const to = startOfMinute(end === null ? now : Math.min(now, end + RECOVER_AFTER_MS))
  const minutes = (to - start) / MINUTE + 2 * condition.windowMinutes
  const stepMinutes = Math.ceil(minutes / (POINTS - 1))
  const from = to - (POINTS - 1) * stepMinutes * MINUTE
  return measureAlert(stores, project, condition, { from, to, stepMinutes })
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

/** Counts the same requests as `measureAlert`, but reads each one, because per-minute stats don't know how many were over the limit. */
const affectedRoutes = (
  { query }: ClickHouse,
  { id, healthCheckPaths }: CountedProject,
  { metric, threshold, environment, routeId }: AlertCondition,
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
      quantileTDigest(0.95)(duration_ms) AS p95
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

/** How the value moved, and which routes pushed it over the limit during `period` */
export async function trafficDuring(
  stores: AlertStores,
  project: CountedProject,
  condition: AlertCondition,
  incident: AlertIncident,
  period: Period,
): Promise<AlertTraffic> {
  const [series, rows] = await Promise.all([
    seriesOf(stores, project, condition, incident),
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

const toAlertDeploy = (deploy: Deploy): AlertDeploy => {
  const { id, service, environment, version, previousVersion, ts, message, author } = deploy
  return { id, service, environment, version, previousVersion, ts, message, author }
}

/** The deploys during a period, newest first. Without an environment, the ones to all of them. */
export async function deploysDuring(
  postgres: Database,
  projectId: string,
  { environment, ...period }: Period & Pick<AlertCondition, 'environment'>,
) {
  const deploys = await listDeployments(postgres, projectId, {
    ...period,
    environment: environment ?? undefined,
    limit: DEPLOYS,
  })
  return deploys.map(toAlertDeploy)
}

/** The deploy that each group of errors is blamed on, by fingerprint */
async function suspectsOf(postgres: Database, projectId: string, fingerprints: string[]) {
  const issues = await postgres.query.issue.findMany({
    columns: { fingerprint: true, suspectDeploymentId: true },
    where: { projectId, kind: 'error', fingerprint: { in: fingerprints } },
  })
  const ids = issues.flatMap((issue) => issue.suspectDeploymentId ?? [])
  const deploys = ids.length > 0 ? await listDeployments(postgres, projectId, { ids }) : []
  const deployOf = new Map(deploys.map((deploy) => [deploy.id, toAlertDeploy(deploy)]))
  return new Map(issues.map((issue) => [issue.fingerprint, deployOf.get(issue.suspectDeploymentId ?? '')]))
}

type ErrorFilter = Period &
  Pick<AlertCondition, 'environment' | 'routeId'> & {
    /** Leave out for the most frequent ones */
    fingerprints?: string[]
  }

/** How often each error happened during a period, and its latest stack trace */
async function occurrencesOf(
  { query }: ClickHouse,
  projectId: string,
  { from, to, environment, routeId, fingerprints }: ErrorFilter,
) {
  let occurrences = query
    .table('exceptions')
    .where('project_id', 'eq', projectId)
    .where('time', 'gte', instant(from))
    .where('time', 'lt', instant(to))
  if (environment) occurrences = occurrences.where('environment', 'eq', environment)
  if (routeId) occurrences = occurrences.where('route_id', 'eq', routeId)
  const counted = occurrences
    .select([
      'fingerprint',
      count('total'),
      rawAs<StackFrame[], 'latest_stack'>('argMax(stack, time)', 'latest_stack'),
    ])
    .groupBy('fingerprint')
    .orderBy('total', 'DESC')
  if (!fingerprints) return counted.limit(FREQUENT_ERRORS).execute()
  const found = await Promise.all(
    batchesOf(fingerprints).map((batch) => counted.where(longList('fingerprint', 'in', batch)).execute()),
  )
  return found.flat().toSorted((a, b) => b.total - a.total)
}

/** The errors that happened during a period, the most frequent first */
export async function errorsDuring(
  { clickhouse, postgres }: AlertStores,
  projectId: string,
  filter: ErrorFilter,
): Promise<AlertError[]> {
  const found = await occurrencesOf(clickhouse, projectId, filter)
  if (found.length === 0) return []

  const ids = found.map((row) => row.fingerprint)
  const groups = selectErrorGroups(clickhouse.query).where('project_id', 'eq', projectId)
  const [details, suspects] = await Promise.all([
    Promise.all(batchesOf(ids).map((batch) => groups.where(longList('fingerprint', 'in', batch)).execute())),
    suspectsOf(postgres, projectId, ids),
  ])
  const groupOf = new Map(details.flat().map((group) => [group.fingerprint, group.latest_occurrence]))
  return found.map(({ fingerprint, total, latest_stack }) => {
    const { type, message, service, service_version, environment, method, route } = groupOf.get(fingerprint)!
    return {
      fingerprint,
      title: errorTitle({ type, message }),
      type,
      message,
      service,
      version: service_version,
      environment,
      route: route ? routeLabel({ method, path: route }) : null,
      count: total,
      stack: framesInApp(latest_stack),
      suspectDeploy: suspects.get(fingerprint) ?? null,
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

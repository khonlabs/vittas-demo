import {
  type ClickHouse,
  epochMs,
  longList,
  rawAs,
  seenVersions,
  selectErrorGroups,
} from '@vittas/clickhouse'
import type { ErrorDetail, ErrorGroup, Grouping, IssueStatus, ScopeQuery } from '@vittas/contracts'
import { fingerprintOf, groupingOf, routeLabel, type TimeBuckets } from '@vittas/core'
import { type Database, listDeployments, schema } from '@vittas/postgres'
import { isLayer } from '@vittas/semantics'
import { and, eq, inArray, ne } from 'drizzle-orm'
import { logsBefore } from './logs'
import { occurrencesOf, requestsWith } from './occurrences'
import { tracesOf } from './requests'
import { slotOf } from './window'

const { issue } = schema

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
/** Looks for example messages and traces in this many recent occurrences */
const RECENT = 100
const MESSAGES = 4
const TRACES = 8

type Stores = { clickhouse: ClickHouse; postgres: Database }
type Selection = Omit<ScopeQuery, 'range'> & { fingerprints?: string[] }

/** Hourly, for the 24 hours up to now. Every number of an error is about these hours, so they add up. */
const lastDay = (now = Date.now()): TimeBuckets => ({
  from: now - DAY,
  to: now,
  bucketMs: HOUR,
  buckets: 24,
})

const sumOf = (counts: number[]) => counts.reduce((sum, value) => sum + value, 0)

/** Groups that still have data to open, most recent first */
async function groupsOf(
  { clickhouse: { query }, postgres }: Stores,
  projectId: string,
  { environment, service, fingerprints }: Selection,
  window: TimeBuckets,
): Promise<ErrorGroup[]> {
  let occurrences = query.table('exceptions').where('project_id', 'eq', projectId)
  if (environment) occurrences = occurrences.where('environment', 'eq', environment)
  if (service) occurrences = occurrences.where('service', 'eq', service)
  if (fingerprints) occurrences = occurrences.where('fingerprint', 'in', fingerprints)
  let groups = selectErrorGroups(query).where('project_id', 'eq', projectId)
  if (fingerprints) groups = groups.where('fingerprint', 'in', fingerprints)

  const [counts, details, issues] = await Promise.all([
    occurrences
      .select([
        'fingerprint',
        rawAs<number[], 'counts'>(
          `countResample(0, ${window.buckets}, 1)(${slotOf('time', window)})`,
          'counts',
        ),
      ])
      .groupBy('fingerprint')
      .execute(),
    groups.execute(),
    postgres.query.issue.findMany({
      columns: { fingerprint: true, status: true, reopenedAt: true, suspectDeploymentId: true },
      where: { projectId, kind: 'error', ...(fingerprints && { fingerprint: { in: fingerprints } }) },
    }),
  ])
  const suspects = issues.flatMap((row) => row.suspectDeploymentId ?? [])
  const deploys = suspects.length > 0 ? await listDeployments(postgres, projectId, { ids: suspects }) : []
  const deployOf = new Map(deploys.map((deploy) => [deploy.id, deploy]))
  const issueOf = new Map(issues.map((row) => [row.fingerprint, row]))
  const trendOf = new Map(counts.map((row) => [row.fingerprint, row.counts]))

  return details
    .flatMap((group) => {
      const trend = trendOf.get(group.fingerprint)
      if (!trend) return []
      const { latest_occurrence: latest } = group
      // A brand new error has no issue until the worker comes around, but it has to be visible right away
      const saved = issueOf.get(group.fingerprint)
      return {
        fingerprint: group.fingerprint,
        type: latest.type,
        message: latest.message,
        service: latest.service,
        environment: latest.environment,
        layer: isLayer(latest.layer) ? latest.layer : 'provider',
        native: latest.native,
        thrownIn: latest.span_name,
        routeId: latest.route_id,
        method: latest.method,
        path: latest.route,
        count: sumOf(trend),
        firstSeen: group.first_seen,
        lastSeen: group.last_seen,
        trend,
        status: saved?.status ?? 'open',
        reopenedAt: saved?.reopenedAt?.getTime() ?? null,
        suspectDeploy: deployOf.get(saved?.suspectDeploymentId ?? '') ?? null,
      } satisfies ErrorGroup
    })
    .sort((a, b) => b.lastSeen - a.lastSeen)
}

export const listErrors = (stores: Stores, projectId: string, selection: Omit<ScopeQuery, 'range'>) =>
  groupsOf(stores, projectId, selection, lastDay())

/** The same error in the other environments that its service runs in, most recent first */
async function sameErrorElsewhere(
  stores: Stores,
  projectId: string,
  { service, environment }: ErrorGroup,
  grouping: Grouping,
): Promise<ErrorDetail['elsewhere']> {
  const seen = await seenVersions(stores.clickhouse, projectId)
  const others = seen.filter((version) => version.service === service && version.environment !== environment)
  if (others.length === 0) return []
  const fingerprints = [...new Set(others.map((place) => fingerprintOf(place, grouping)))]
  const groups = await groupsOf(stores, projectId, { fingerprints }, lastDay())
  return groups.map(({ environment, fingerprint, lastSeen }) => ({ environment, fingerprint, lastSeen }))
}

export async function errorDetailOf(
  stores: Stores,
  projectId: string,
  fingerprint: string,
): Promise<ErrorDetail | null> {
  const window = lastDay()
  const { clickhouse } = stores
  const day = { fingerprint, from: window.from }
  const [[group], issue, occurrences, recent] = await Promise.all([
    groupsOf(stores, projectId, { fingerprints: [fingerprint] }, window),
    stores.postgres.query.issue.findFirst({
      columns: { id: true },
      where: { projectId, kind: 'error', fingerprint },
    }),
    occurrencesOf(clickhouse, projectId, day),
    clickhouse.query
      .table('exceptions')
      .where('project_id', 'eq', projectId)
      .where('fingerprint', 'eq', fingerprint)
      .select([
        epochMs('time', 'ts'),
        'trace_id',
        'service',
        'service_version',
        'environment',
        'type',
        'message',
        'method',
        'route',
        'stack',
        'host',
        'runtime',
        'uptime_ms',
      ])
      .orderBy('time', 'DESC')
      .limit(RECENT)
      .execute(),
  ])
  const [latest] = recent
  if (!group || !latest) return null

  const { type, message, stack, method, route } = latest
  const grouping = groupingOf({
    type,
    message,
    stack,
    route: route ? routeLabel({ method, path: route }) : null,
  })
  const traceIds = [...new Set(recent.map((row) => row.trace_id))].slice(0, TRACES)
  const [requests, logs, traces, elsewhere] = await Promise.all([
    requestsWith(clickhouse, projectId, { ...day, service: latest.service }),
    logsBefore(clickhouse, projectId, {
      ts: latest.ts,
      traceId: latest.trace_id,
      service: latest.service,
      version: latest.service_version,
      environment: latest.environment,
      inRequest: route !== '',
    }),
    tracesOf(clickhouse, projectId, traceIds),
    sameErrorElsewhere(stores, projectId, group, grouping),
  ])
  return {
    group,
    issueId: issue?.id ?? null,
    stack,
    rawMessages: [...new Set(recent.map((row) => row.message))].slice(0, MESSAGES),
    grouping,
    buckets: group.trend.map((count, slot) => ({ ts: window.from + slot * window.bucketMs, count })),
    bucketMs: window.bucketMs,
    occurrences,
    elsewhere,
    process: { host: latest.host, runtime: latest.runtime, uptimeMs: latest.uptime_ms },
    requests,
    logsBefore: logs,
    traces,
  }
}

/** Unresolved errors of these projects in one of their environments or in all, counted the same way as the errors page */
export async function openErrorCounts({ clickhouse, postgres }: Stores, projectIds: string[]) {
  const [groups, closed] = await Promise.all([
    clickhouse.query
      .table('exceptions')
      .select(['project_id', 'environment', 'fingerprint'])
      .where(longList('project_id', 'in', projectIds))
      .groupBy(['project_id', 'environment', 'fingerprint'])
      .execute(),
    postgres
      .select({ projectId: issue.projectId, fingerprint: issue.fingerprint })
      .from(issue)
      .where(
        and(
          inArray(issue.projectId, projectIds),
          eq(issue.kind, 'error'),
          ne(issue.status, 'open' satisfies IssueStatus),
        ),
      ),
  ])
  const isClosed = new Set(closed.map((row) => `${row.projectId} ${row.fingerprint}`))
  const open = groups.filter((row) => !isClosed.has(`${row.project_id} ${row.fingerprint}`))
  const byProject = Map.groupBy(open, (row) => row.project_id)
  return (projectId: string, environment: string | undefined) =>
    byProject.get(projectId)?.filter((row) => !environment || row.environment === environment).length ?? 0
}

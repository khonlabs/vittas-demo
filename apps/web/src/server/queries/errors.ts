import {
  type ClickHouse,
  epochMs,
  isOneOf,
  longList,
  rawAs,
  seenVersions,
  selectErrorGroups,
} from '@vittas/clickhouse'
import type { ErrorDetail, ErrorGroup, ErrorImpact, Grouping, ScopeQuery } from '@vittas/contracts'
import {
  fingerprintOf,
  groupingOf,
  isHarmless,
  routeLabel,
  type TimeBuckets,
  worstImpact,
} from '@vittas/core'
import { type Database, listDeployments, schema } from '@vittas/postgres'
import { isLayer } from '@vittas/semantics'
import { eq, inArray } from 'drizzle-orm'
import { deployBefore } from './issues'
import { logsBefore } from './logs'
import { occurrencesOf, requestsWith } from './occurrences'
import { tracesOf } from './requests'
import { slotOf } from './window'

const { errorFingerprint, issue } = schema

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
/** Looks for example messages and traces in this many recent occurrences */
const RECENT = 100
const MESSAGES = 4
const TRACES = 8

type Stores = { clickhouse: ClickHouse; postgres: Database }
type Selection = Omit<ScopeQuery, 'range'> & { fingerprints?: string[] }

/** An error on the list, and how to find everything that belongs to it */
type FoundError = {
  group: ErrorGroup
  /** Null until the worker has saved it as an issue */
  issueId: string | null
  /** The latest first */
  fingerprints: string[]
}

type Hours = Omit<TimeBuckets, 'completeUntil'>

/** Hourly, for the 24 hours up to now. Every number of an error is about these hours, so they add up. */
const lastDay = (now = Date.now()): Hours => ({
  from: now - DAY,
  to: now,
  bucketMs: HOUR,
  buckets: 24,
})

const sumOf = (counts: number[]) => counts.reduce((sum, value) => sum + value, 0)

/** The issues of errors, with every fingerprint that leads to them. Without a selection, those of the whole project. */
const errorIssues = (postgres: Database, projectId: string, fingerprints?: string[]) =>
  postgres.query.issue.findMany({
    columns: {
      id: true,
      fingerprint: true,
      status: true,
      impact: true,
      firstSeenAt: true,
      reopenedAt: true,
      worsenedAt: true,
      suspectDeploymentId: true,
    },
    with: { fingerprints: { columns: { fingerprint: true } } },
    where: {
      projectId,
      kind: 'error',
      ...(fingerprints && { fingerprints: { fingerprint: { in: fingerprints } } }),
    },
  })
/** Errors that still have data to open, most recent first */
async function findErrors(
  { clickhouse: { query }, postgres }: Stores,
  projectId: string,
  { environment, service, fingerprints }: Selection,
  window: Hours,
): Promise<FoundError[]> {
  const issues = await errorIssues(postgres, projectId, fingerprints)
  const issueOf = new Map(
    issues.flatMap((issue) => issue.fingerprints.map(({ fingerprint }) => [fingerprint, issue])),
  )
  const selected = fingerprints && [...new Set([...issueOf.keys(), ...fingerprints])]
  let occurrences = query.table('exceptions').where('project_id', 'eq', projectId)
  if (environment) occurrences = occurrences.where('environment', 'eq', environment)
  if (service) occurrences = occurrences.where('service', 'eq', service)
  if (selected) occurrences = occurrences.where(isOneOf(selected))
  let groups = selectErrorGroups(query).where('project_id', 'eq', projectId)
  if (selected) groups = groups.where(isOneOf(selected))

  const suspects = issues.flatMap((issue) => issue.suspectDeploymentId ?? [])
  const [counts, details, deploys] = await Promise.all([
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
    suspects.length > 0 ? listDeployments(postgres, projectId, { ids: suspects }) : [],
  ])
  const deployOf = new Map(deploys.map((deploy) => [deploy.id, deploy]))
  const trendOf = new Map(counts.map((row) => [row.fingerprint, row.counts]))
  const errors = Map.groupBy(
    details.filter((group) => trendOf.has(group.fingerprint)),
    ({ fingerprint }) => issueOf.get(fingerprint)?.id ?? fingerprint,
  )

  return [...errors.values()]
    .map((unsorted) => {
      const own = unsorted.toSorted((a, b) => b.last_seen - a.last_seen)
      const { fingerprint, latest_occurrence: latest, last_seen: lastSeen } = own[0]!
      // A brand new error has no issue until the worker comes around, but it has to be visible right away
      const issue = issueOf.get(fingerprint)
      const trend = own
        .map((group) => trendOf.get(group.fingerprint)!)
        .reduce((sums, counts) => sums.map((sum, slot) => sum + counts[slot]!))
      const firstSeen = issue?.firstSeenAt.getTime() ?? lastSeen
      return {
        group: {
          fingerprint: issue?.fingerprint ?? fingerprint,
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
          firstSeen: own.reduce((first, group) => Math.min(first, group.first_seen), firstSeen),
          lastSeen,
          trend,
          status: issue?.status ?? 'open',
          impact: issue?.impact ?? worstImpact(own.map((group) => group.worst_impact)),
          reopenedAt: issue?.reopenedAt?.getTime() ?? null,
          worsenedAt: issue?.worsenedAt?.getTime() ?? null,
          suspectDeploy: deployOf.get(issue?.suspectDeploymentId ?? '') ?? null,
        },
        issueId: issue?.id ?? null,
        fingerprints: own.map((group) => group.fingerprint),
      } satisfies FoundError
    })
    .sort((a, b) => b.group.lastSeen - a.group.lastSeen)
}

export async function listErrors(
  stores: Stores,
  projectId: string,
  selection: Omit<ScopeQuery, 'range'>,
): Promise<ErrorGroup[]> {
  const errors = await findErrors(stores, projectId, selection, lastDay())
  return errors.map(({ group }) => group)
}

/** The same error in the other environments that its service runs in, most recent first */
async function sameErrorElsewhere(
  stores: Stores,
  projectId: string,
  { service, environment }: ErrorGroup,
  groupings: Grouping[],
): Promise<ErrorDetail['elsewhere']> {
  const seen = await seenVersions(stores.clickhouse, projectId)
  const others = seen.filter((version) => version.service === service && version.environment !== environment)
  if (others.length === 0) return []
  const fingerprints = others.flatMap((place) => groupings.map((grouping) => fingerprintOf(place, grouping)))
  const errors = await findErrors(stores, projectId, { fingerprints: [...new Set(fingerprints)] }, lastDay())
  return errors.map(({ group: { environment, fingerprint, lastSeen } }) => ({
    environment,
    fingerprint,
    lastSeen,
  }))
}

const recentOccurrences = ({ query }: ClickHouse, projectId: string, fingerprints: string[]) =>
  query
    .table('exceptions')
    .where('project_id', 'eq', projectId)
    .where(isOneOf(fingerprints))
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
    .execute()
type Occurrence = Awaited<ReturnType<typeof recentOccurrences>>[number]

const groupingIn = ({ type, message, stack, method, route }: Occurrence) =>
  groupingOf({ type, message, stack, route: route ? routeLabel({ method, path: route }) : null })

export async function errorDetailOf(
  stores: Stores,
  projectId: string,
  fingerprint: string,
): Promise<ErrorDetail | null> {
  const window = lastDay()
  const { clickhouse } = stores
  const [error] = await findErrors(stores, projectId, { fingerprints: [fingerprint] }, window)
  if (!error) return null
  const { group, issueId, fingerprints } = error
  const day = { fingerprints, from: window.from }
  const [occurrences, recent] = await Promise.all([
    occurrencesOf(clickhouse, projectId, day),
    recentOccurrences(clickhouse, projectId, fingerprints),
  ])
  const [latest] = recent
  if (!latest) return null

  // The latest one comes first
  const groupings = recent.map(groupingIn)
  const traceIds = [...new Set(recent.map((row) => row.trace_id))].slice(0, TRACES)
  const [requests, logs, traces, elsewhere, deploy] = await Promise.all([
    requestsWith(clickhouse, projectId, { ...day, service: latest.service }),
    logsBefore(clickhouse, projectId, {
      ts: latest.ts,
      traceId: latest.trace_id,
      service: latest.service,
      version: latest.service_version,
      environment: latest.environment,
      inRequest: latest.route !== '',
    }),
    tracesOf(clickhouse, projectId, traceIds),
    // Another environment can have seen other messages of the same error
    sameErrorElsewhere(stores, projectId, group, groupings),
    deployBefore(stores.postgres, projectId, group),
  ])
  return {
    group,
    issueId,
    stack: latest.stack,
    rawMessages: [...new Set(recent.map((row) => row.message))].slice(0, MESSAGES),
    grouping: groupings[0]!,
    learned: new Set(groupings.map(({ message }) => message)).size > 1,
    buckets: group.trend.map((count, slot) => ({ ts: window.from + slot * window.bucketMs, count })),
    bucketMs: window.bucketMs,
    occurrences,
    deployBefore: deploy,
    elsewhere,
    process: { host: latest.host, runtime: latest.runtime, uptimeMs: latest.uptime_ms },
    requests,
    logsBefore: logs,
    traces,
  }
}

/** Unresolved errors of these projects that did harm, in one of their environments or in all. Counts a new one before it has an issue. */
export async function openErrorCounts({ clickhouse, postgres }: Stores, projectIds: string[]) {
  const [groups, known] = await Promise.all([
    clickhouse.query
      .table('exceptions')
      .select([
        'project_id',
        'environment',
        'fingerprint',
        rawAs<ErrorImpact, 'worst'>('max(impact)', 'worst'),
      ])
      .where(longList('project_id', 'in', projectIds))
      .groupBy(['project_id', 'environment', 'fingerprint'])
      .execute(),
    postgres
      .select({
        projectId: errorFingerprint.projectId,
        fingerprint: errorFingerprint.fingerprint,
        issueId: issue.id,
        status: issue.status,
        impact: issue.impact,
      })
      .from(errorFingerprint)
      .innerJoin(issue, eq(issue.id, errorFingerprint.issueId))
      .where(inArray(errorFingerprint.projectId, projectIds)),
  ])
  const issueOf = new Map(known.map((row) => [`${row.projectId} ${row.fingerprint}`, row]))
  const open = groups.flatMap((row) => {
    const issue = issueOf.get(`${row.project_id} ${row.fingerprint}`)
    const isOpen = (issue?.status ?? 'open') === 'open' && !isHarmless(issue?.impact ?? row.worst)
    return isOpen ? [{ ...row, error: issue?.issueId ?? row.fingerprint }] : []
  })
  const byProject = Map.groupBy(open, (row) => row.project_id)
  return (projectId: string, environment: string | undefined) => {
    const inProject = byProject.get(projectId) ?? []
    return new Set(
      inProject.filter((row) => !environment || row.environment === environment).map(({ error }) => error),
    ).size
  }
}

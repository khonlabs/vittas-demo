import { type ClickHouse, count, instant, isOneOf, longList, rawAs } from '@vittas/clickhouse'
import type { ErrorDetail, ErrorImpact, Occurrences } from '@vittas/contracts'
import { batchesOf, HARMLESS } from '@vittas/core'
import { type Database, schema } from '@vittas/postgres'
import { and, eq, inArray } from 'drizzle-orm'

const { errorFingerprint } = schema

const DAY = 24 * 60 * 60_000
/** People look for what stands out, not for a complete list */
const MOST_COMMON = 5

const DID_HARM = `NOT IN (${HARMLESS.map((impact) => `'${impact}'`).join(', ')})`

/** The occurrences of one error since a moment */
type Selection = { fingerprints: string[]; from: number }

const selectOccurrences = ({ query }: ClickHouse, projectId: string, { fingerprints, from }: Selection) =>
  query
    .table('exceptions')
    .where('project_id', 'eq', projectId)
    .where(isOneOf(fingerprints))
    .where('time', 'gte', instant(from))

/** What the occurrences have in common: where they ran and what they were doing */
export async function occurrencesOf(
  clickhouse: ClickHouse,
  projectId: string,
  selection: Selection,
): Promise<Occurrences> {
  const rows = await selectOccurrences(clickhouse, projectId, selection)
    .select([
      'service_version',
      'route_id',
      'method',
      'route',
      count('total'),
      rawAs<number, 'escaped'>(`countIf(impact = 'uncaught')`, 'escaped'),
    ])
    .groupBy(['service_version', 'route_id', 'method', 'route'])
    .execute()
  type Row = (typeof rows)[number]
  const sumOf = (some: Row[]) => some.reduce((sum, { total }) => sum + total, 0)
  const mostCommon = (valueOf: (row: Row) => string) =>
    [...Map.groupBy(rows, valueOf)]
      .map(([value, same]) => ({ value, count: sumOf(same), row: same[0]! }))
      .sort((a, b) => b.count - a.count)
      .slice(0, MOST_COMMON)
  return {
    count: sumOf(rows),
    uncaught: rows.reduce((sum, { escaped }) => sum + escaped, 0),
    versions: mostCommon((row) => row.service_version).map(({ value, count }) => ({ value, count })),
    routes: mostCommon((row) => row.route_id).map(({ value, count, row }) => ({
      routeId: value,
      method: row.method,
      path: row.route,
      count,
    })),
  }
}

/**
 * The requests and jobs of the service that the error happened in, and how many of them failed because of it.
 * One can fail because of something else after the app had handled this error.
 */
export async function requestsWith(
  clickhouse: ClickHouse,
  projectId: string,
  { service, ...selection }: Selection & { service: string },
): Promise<ErrorDetail['requests']> {
  const [row] = await clickhouse.query
    .table('requests')
    .withCTE(
      'hit',
      selectOccurrences(clickhouse, projectId, selection)
        .select(['trace_id', rawAs<ErrorImpact, 'worst'>('max(impact)', 'worst')])
        .groupBy('trace_id'),
    )
    .where('project_id', 'eq', projectId)
    // A long job can start well before its error
    .where('start_time', 'gte', instant(selection.from - DAY))
    .where('service', 'eq', service)
    .where((is) => is.raw('trace_id IN (SELECT trace_id FROM hit)'))
    .select([
      rawAs<number, 'total'>('uniqExact(trace_id)', 'total'),
      rawAs<number, 'failures'>(
        `uniqExactIf(trace_id, failed AND trace_id IN (SELECT trace_id FROM hit WHERE worst ${DID_HARM}))`,
        'failures',
      ),
    ])
    .execute()
  return { total: row?.total ?? 0, failed: row?.failures ?? 0 }
}

type LastDay = { count: number; failedRequests: number }

/**
 * How often the error of each issue happened in the last 24 hours, and how many requests and jobs failed because of it.
 * By the id of the issue, and without the issues that are no error.
 */
export async function lastDayOf(
  { clickhouse: { query }, postgres }: { clickhouse: ClickHouse; postgres: Database },
  projectId: string,
  issueIds: string[],
): Promise<Map<string, LastDay>> {
  if (issueIds.length === 0) return new Map()
  const known = await postgres
    .select({ fingerprint: errorFingerprint.fingerprint, issueId: errorFingerprint.issueId })
    .from(errorFingerprint)
    .where(and(eq(errorFingerprint.projectId, projectId), inArray(errorFingerprint.issueId, issueIds)))
  const from = Date.now() - DAY
  const failures = query
    .table('requests')
    .select(['trace_id', 'service'])
    .where('project_id', 'eq', projectId)
    // A long job can start well before its error
    .where('start_time', 'gte', instant(from - DAY))
    .where('failed', 'eq', true)
  const counted = await Promise.all(
    batchesOf(known.map(({ fingerprint }) => fingerprint)).map((batch) =>
      query
        .table('exceptions')
        .withCTE('failures', failures)
        .where('project_id', 'eq', projectId)
        .where(longList('fingerprint', 'in', batch))
        .where('time', 'gte', instant(from))
        .select([
          'fingerprint',
          count('total'),
          rawAs<number, 'failed_requests'>(
            `uniqExactIf(trace_id, impact ${DID_HARM} AND (trace_id, service) IN (SELECT trace_id, service FROM failures))`,
            'failed_requests',
          ),
        ])
        .groupBy('fingerprint')
        .execute(),
    ),
  )
  const countsOf = new Map(counted.flat().map((row) => [row.fingerprint, row]))
  const byIssue = Map.groupBy(known, ({ issueId }) => issueId)
  return new Map(
    [...byIssue].map(([issueId, fingerprints]) => {
      const rows = fingerprints.flatMap(({ fingerprint }) => countsOf.get(fingerprint) ?? [])
      const count = rows.reduce((sum, row) => sum + row.total, 0)
      return [issueId, { count, failedRequests: rows.reduce((sum, row) => sum + row.failed_requests, 0) }]
    }),
  )
}

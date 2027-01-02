import { type ClickHouse, count, instant, isOneOf, rawAs } from '@vittas/clickhouse'
import type { ErrorDetail, ErrorImpact, Occurrences } from '@vittas/contracts'

const DAY = 24 * 60 * 60_000
/** People look for what stands out, not for a complete list */
const MOST_COMMON = 5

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
        `uniqExactIf(trace_id, failed AND trace_id IN (SELECT trace_id FROM hit WHERE worst NOT IN ('background', 'handled')))`,
        'failures',
      ),
    ])
    .execute()
  return { total: row?.total ?? 0, failed: row?.failures ?? 0 }
}

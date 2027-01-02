import { type ClickHouse, type CountedProject, rawAs } from '@vittas/clickhouse'
import type {
  Breakdown,
  BreakdownGroup,
  BreakdownMeasure,
  BreakdownQuery,
  Dimension,
} from '@vittas/contracts'
import { type TimeBuckets, windowOf } from '@vittas/core'
import type { Database } from '@vittas/postgres'
import { namedRoutes } from './catalog'
import { deploysDuring } from './deploys'
import { COLUMNS, everyBucket, type Rows, selectRequests, SENT_BYTES, slot, STATS, toStats } from './requests'

/** Someone who looks for more than this finds it faster with a filter. */
const MAX_GROUPS = 100
/** As many as people can tell apart by color */
const MAX_LINES = 5

/** What the groups are sorted by for each measure */
const ORDER = {
  count: 'total',
  errorRate: 'failure_rate',
  p95: 'p95',
  sentBytes: 'sent_bytes',
} as const satisfies Record<BreakdownMeasure, string>

/** The name of the group that a request is in. Every name is text, also a status code. */
const groupOf = (by: Dimension) => `toString(${COLUMNS[by]})`

async function groupsOf(rows: Rows, by: Dimension, measure: BreakdownMeasure) {
  const found = await rows()
    .select([
      rawAs<string, 'name'>(groupOf(by), 'name'),
      ...STATS,
      SENT_BYTES,
      rawAs<number, 'failure_rate'>('failures / total', 'failure_rate'),
      rawAs<number, 'every_group'>('count() OVER ()', 'every_group'),
    ])
    .groupBy('name')
    .orderBy(ORDER[measure], 'DESC')
    .orderBy('total', 'DESC')
    .orderBy('name')
    .limit(MAX_GROUPS)
    .execute()
  return {
    groups: found.map((row): BreakdownGroup => ({
      ...toStats(row),
      name: row.name,
      sentBytes: row.sent_bytes,
    })),
    hidden: Math.max(0, (found[0]?.every_group ?? 0) - found.length),
  }
}

async function linesOf(
  rows: Rows,
  by: Dimension,
  measure: BreakdownMeasure,
  names: string[],
  window: TimeBuckets,
): Promise<Breakdown['lines']> {
  if (names.length === 0) return []
  const found = await rows()
    .where((is) => is.or(names.map((name) => is.fn('equals', is.raw(groupOf(by)), is.value(name)))))
    .select([rawAs<string, 'name'>(groupOf(by), 'name'), slot(window), ...STATS, SENT_BYTES])
    .groupBy(['name', 'slot'])
    .execute()
  // Without requests nothing was sent, but how fast they are and how often they fail is unknown
  const quiet = measure === 'count' || measure === 'sentBytes' ? 0 : null
  return names.map((name) => ({
    name,
    values: everyBucket(
      found.filter((row) => row.name === name),
      window,
      (row) => ({ value: row ? { ...toStats(row), sentBytes: row.sent_bytes }[measure] : quiet }),
    ).map(({ value }) => value),
  }))
}

/** Requests split by one dimension: the numbers of each group, and one of the numbers over time for the first few. */
export async function breakdownOf(
  { clickhouse, postgres }: { clickhouse: ClickHouse; postgres: Database },
  project: CountedProject,
  { range, measure, by, ...filter }: BreakdownQuery,
): Promise<Breakdown> {
  const window = windowOf(range)
  const rows = await selectRequests(clickhouse, project, { ...filter, by }, window)
  const [{ groups, hidden }, deploys] = await Promise.all([
    groupsOf(rows, by, measure),
    deploysDuring(postgres, project.id, window, filter),
  ])
  const names = groups.map(({ name }) => name)
  const [lines, routes] = await Promise.all([
    linesOf(rows, by, measure, names.slice(0, MAX_LINES), window),
    by === 'route' ? namedRoutes(clickhouse, project.id, names) : [],
  ])
  return {
    measure,
    by,
    from: window.from,
    bucketMs: window.bucketMs,
    completeUntil: window.completeUntil,
    groups,
    routes,
    hidden,
    lines,
    deploys,
  }
}

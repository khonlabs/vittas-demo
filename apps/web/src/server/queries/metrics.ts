import { type ClickHouse, compiled, param } from '@vittas/clickhouse'
import type {
  MetricDetail,
  MetricExample,
  MetricKind,
  MetricLine,
  MetricList,
  MetricQuery,
  Range,
  ScopeQuery,
} from '@vittas/contracts'
import { completeBars, quantileOf, type TimeBuckets, windowOf } from '@vittas/core'
import type { Database } from '@vittas/postgres'
import { deploysDuring } from './deploys'
import { tracesOf } from './requests'

/**
 * A counter only says something next to its previous point, so read a little more than the range.
 * Longer than any usual time between two exports.
 */
const LOOKBACK_MS = 5 * 60_000
/** Apps send their metrics once or twice a minute, so a shorter bar would often be empty */
const SHORTEST_BAR_MS = 60_000
/** There are no more colors that everybody can tell apart */
const MAX_LINES = 5
/** More than this comes from something that puts ids in names */
const MAX_METRICS = 500
/** The first one stands for the metric when there is room for one number */
const PERCENTILES = [0.95, 0.5, 0.99] as const

/** Everything measured in one period, in a form that can be added up over periods. The parts of an amount are one point together. */
type Tally = { points: number; total: number; count: number; sum: number; buckets: Map<number, number> }

type TallyRow = {
  line: string
  /** How many lines there are, also counting those left out */
  lines: number
  slot: number
  kind: MetricKind
  unit: string
  description: string
  points: number
  total: number
  count: number
  sum: number
  /** Keys arrive as text, and the last one is `inf` */
  buckets: Record<string, number>
}

const tallyOf = ({ points, total, count, sum, buckets }: TallyRow): Tally => ({
  points,
  total,
  count,
  sum,
  buckets: new Map(
    Object.entries(buckets).map(([upper, n]) => [
      upper === 'inf' ? Number.POSITIVE_INFINITY : Number(upper),
      n,
    ]),
  ),
})

function addUp(tallies: Tally[]): Tally {
  const all: Tally = { points: 0, total: 0, count: 0, sum: 0, buckets: new Map() }
  for (const tally of tallies) {
    all.points += tally.points
    all.total += tally.total
    all.count += tally.count
    all.sum += tally.sum
    for (const [upper, n] of tally.buckets) all.buckets.set(upper, (all.buckets.get(upper) ?? 0) + n)
  }
  return all
}

/** The one number a tally stands for. A distribution sent without buckets only has an average. */
function read(kind: MetricKind, tally: Tally, percentile: number = PERCENTILES[0]): number | null {
  if (kind === 'counter') return tally.total
  if (kind === 'gauge' || kind === 'amount') return tally.points > 0 ? tally.total / tally.points : null
  if (tally.count === 0) return null
  return tally.buckets.size > 0 ? quantileOf(tally.buckets, percentile) : tally.sum / tally.count
}

type Selection = {
  environment?: string
  service?: string
  /** Every metric of the project when not given */
  metric?: string
  /** What to tell lines apart by: `metric`, which gives every service in every environment its own line too, or what `MetricQuery.by` allows */
  by: string
}

const ATTRIBUTE = 'attributes.'
/** No name of a metric, a service or an environment has this in it */
const SEPARATOR = '\n'

/**
 * Adds up what was measured in each period, for the lines with the most to show. Different metrics are taken by name,
 * because nothing says whether a number of bytes is more than a number of orders.
 *
 * Most apps send totals since they started counting. `before` is what was already counted at the previous point,
 * so taking it off leaves what happened in between. When a total is lower than before, the app started again from zero.
 *
 * The first total of a series is new when its library was already reporting right before the range, because then it would
 * have sent this series too. Otherwise nothing says when it grew.
 */
async function talliesOf(
  { query }: ClickHouse,
  projectId: string,
  { environment = '', service = '', metric = '', by }: Selection,
  { from, to, bucketMs }: TimeBuckets,
) {
  const since = param('Int64', from - LOOKBACK_MS)
  return query.query<TallyRow>(compiled`
    WITH
      reporting AS (
        SELECT service, environment, instance, scope
        FROM metric_points
        WHERE project_id = ${param('UUID', projectId)}
          AND time >= fromUnixTimestamp64Milli(${since})
          AND time < fromUnixTimestamp64Milli(${param('Int64', from)})
      ),
      points AS (
        SELECT
          multiIf(
            ${by} = 'metric', concat(metric, ${SEPARATOR}, service, ${SEPARATOR}, environment),
            ${by} = 'service', service,
            ${by} = 'environment', environment,
            ${by} = 'instance', instance,
            startsWith(${by}, ${ATTRIBUTE}), attributes[substring(${by}, ${ATTRIBUTE.length + 1})],
            ''
          ) AS line,
          (service, environment, instance) AS process,
          time, kind, unit, description, value, toInt64(p.count) AS count, sum,
          CAST(p.buckets, 'Map(String, Int64)') AS buckets,
          multiIf(
            NOT cumulative, 'nothing',
            row_number() OVER previous = 1, if(
              start_time >= fromUnixTimestamp64Milli(${since}) OR (service, environment, instance, scope) IN reporting,
              'nothing', 'everything'
            ),
            value < lagInFrame(value) OVER previous OR count < lagInFrame(count) OVER previous, 'nothing',
            'previous'
          ) AS counted,
          lagInFrame(value) OVER previous AS previous_value,
          lagInFrame(count) OVER previous AS previous_count,
          lagInFrame(sum) OVER previous AS previous_sum,
          lagInFrame(buckets) OVER previous AS previous_buckets
        FROM metric_points AS p
        WHERE project_id = ${param('UUID', projectId)}
          AND (${metric} = '' OR metric = ${metric})
          AND (${environment} = '' OR environment = ${environment})
          AND (${service} = '' OR service = ${service})
          AND time >= fromUnixTimestamp64Milli(${since})
          AND time < fromUnixTimestamp64Milli(${param('Int64', to)})
        WINDOW previous AS (PARTITION BY metric, series ORDER BY time ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
      ),
      increases AS (
        SELECT
          line, process, time, kind, unit, description,
          value - multiIf(counted = 'nothing', 0, counted = 'everything', value, previous_value) AS value,
          count - multiIf(counted = 'nothing', 0, counted = 'everything', count, previous_count) AS count,
          sum - multiIf(counted = 'nothing', 0, counted = 'everything', sum, previous_sum) AS sum,
          mapSubtract(
            buckets,
            multiIf(counted = 'nothing', CAST(map(), 'Map(String, Int64)'), counted = 'everything', buckets, previous_buckets)
          ) AS buckets
        FROM points
        WHERE time >= fromUnixTimestamp64Milli(${param('Int64', from)})
      ),
      tallies AS (
        SELECT
          line,
          intDiv(toUnixTimestamp64Milli(time) - ${param('Int64', from)}, ${param('Int64', bucketMs)}) AS slot,
          any(i.kind) AS kind,
          any(i.unit) AS unit,
          any(i.description) AS description,
          countIf(i.kind != 'amount') + uniqExactIf((process, time), i.kind = 'amount') AS points,
          sum(i.value) AS total,
          sum(i.count) AS count,
          sum(i.sum) AS sum,
          sumMap(i.buckets) AS buckets
        FROM increases AS i
        GROUP BY line, slot
      )
    SELECT * FROM (
      SELECT
        *,
        uniqExact(line) OVER () AS lines,
        sum(
          multiIf(${by} = 'metric', 0, kind IN ('gauge', 'amount'), total / points, total + count)
        ) OVER (PARTITION BY line) AS size
      FROM tallies
    )
    QUALIFY dense_rank() OVER (ORDER BY size DESC, line) <= ${by === 'metric' ? MAX_METRICS : MAX_LINES}
    ORDER BY size DESC, line, slot
  `)
}

type Tallies = Awaited<ReturnType<typeof talliesOf>>

/** Splits rows into one group per line, still with the largest first */
const linesOf = (rows: Tallies) => [...Map.groupBy(rows, (row) => row.line)]

/** One number per period. Periods in which nothing was measured are null, so the chart shows a gap instead of a guess. */
function valuesOf(kind: MetricKind, rows: TallyRow[], { buckets }: TimeBuckets, percentile?: number) {
  const bySlot = new Map(rows.map((row) => [row.slot, row]))
  return Array.from({ length: buckets }, (_, slot) => {
    const row = bySlot.get(slot)
    return row ? read(kind, tallyOf(row), percentile) : null
  })
}

const lineOf = (
  name: string,
  kind: MetricKind,
  rows: TallyRow[],
  window: TimeBuckets,
  percentile?: number,
): MetricLine => ({
  name,
  value: read(kind, addUp(rows.map(tallyOf)), percentile),
  values: valuesOf(kind, rows, window, percentile),
})

function barsOf(range: Range): TimeBuckets {
  const window = windowOf(range)
  if (window.bucketMs >= SHORTEST_BAR_MS) return window
  const from = Math.floor(window.from / SHORTEST_BAR_MS) * SHORTEST_BAR_MS
  return {
    ...window,
    from,
    bucketMs: SHORTEST_BAR_MS,
    buckets: Math.ceil((window.to - from) / SHORTEST_BAR_MS),
  }
}

const inOrder = new Intl.Collator('en').compare

export async function listMetrics(
  clickhouse: ClickHouse,
  projectId: string,
  { range, ...selection }: ScopeQuery,
): Promise<MetricList> {
  const window = barsOf(range)
  const rows = await talliesOf(clickhouse, projectId, { ...selection, by: 'metric' }, window)
  const metrics = linesOf(rows)
    .map(([line, tallies]) => {
      const [name = '', service = '', environment = ''] = line.split(SEPARATOR)
      const { kind, unit, description } = tallies[0]!
      const { value, values } = lineOf(name, kind, tallies, window)
      // A gauge is right from its first value, but a count has to wait for the rest
      const trend = kind === 'counter' ? values.slice(0, completeBars(window)) : values
      return { name, service, environment, kind, unit, description, value, trend }
    })
    .toSorted(
      (a, b) =>
        inOrder(a.name, b.name) || inOrder(a.service, b.service) || inOrder(a.environment, b.environment),
    )
  return { metrics, hidden: (rows[0]?.lines ?? 0) - metrics.length }
}

/** Leave out what it is not about */
type Place = Omit<ScopeQuery, 'range'>

type Description = Pick<MetricDetail, 'kind' | 'unit' | 'description'> & {
  points: number
  attributes: string[]
  services: number
  environments: number
  instances: number
}

/** What a metric is, which does not depend on the range, and what its lines in this range can be split by */
async function describe(
  { query }: ClickHouse,
  projectId: string,
  metric: string,
  { environment = '', service = '' }: Place,
  { from, to }: TimeBuckets,
) {
  const [found] = await query.query<Description>(compiled`
    WITH
      (${environment} = '' OR environment = ${environment})
      AND (${service} = '' OR service = ${service})
      AND time >= fromUnixTimestamp64Milli(${param('Int64', from)})
      AND time < fromUnixTimestamp64Milli(${param('Int64', to)}) AS shown
    SELECT
      count() AS points,
      argMax(p.kind, time) AS kind,
      argMax(p.unit, time) AS unit,
      argMax(p.description, time) AS description,
      arraySort(groupUniqArrayArrayIf(mapKeys(p.attributes), shown)) AS attributes,
      uniqIf(service, shown) AS services,
      uniqIf(environment, shown) AS environments,
      uniqIf(instance, shown) AS instances
    FROM metric_points AS p
    WHERE project_id = ${param('UUID', projectId)} AND metric = ${metric}
  `)
  if (!found?.points) return null
  const { kind, unit, description, attributes, services, environments, instances } = found
  const dimensions = [
    // Something with a single value splits nothing
    ...(services > 1 ? ['service'] : []),
    ...(environments > 1 ? ['environment'] : []),
    ...(instances > 1 ? ['instance'] : []),
    ...attributes.map((name) => `${ATTRIBUTE}${name}`),
  ]
  return { kind, unit, description, dimensions }
}

/** Enough to see what the requests have in common */
const EXAMPLES = 10

type ExampleRow = {
  ts: number
  value: number
  attributes: Record<string, string>
  trace_id: string
  span_id: string
}

/** Measurements whose request is still known. An app can send the same one again with every point, and it only counts once. */
async function examplesOf(
  clickhouse: ClickHouse,
  projectId: string,
  metric: string,
  { environment = '', service = '' }: Place,
  { from, to }: TimeBuckets,
): Promise<MetricExample[]> {
  const rows = await clickhouse.query.query<ExampleRow>(compiled`
    SELECT toUnixTimestamp64Milli(e.time) AS ts, e.value AS value, attributes, e.trace_id AS trace_id, e.span_id AS span_id
    FROM metric_points ARRAY JOIN exemplars AS e
    WHERE project_id = ${param('UUID', projectId)}
      AND metric = ${metric}
      AND (${environment} = '' OR environment = ${environment})
      AND (${service} = '' OR service = ${service})
      AND time >= fromUnixTimestamp64Milli(${param('Int64', from)})
      AND time < fromUnixTimestamp64Milli(${param('Int64', to + LOOKBACK_MS)})
      AND e.time >= fromUnixTimestamp64Milli(${param('Int64', from)})
      AND e.time < fromUnixTimestamp64Milli(${param('Int64', to)})
    ORDER BY if(kind = 'histogram', value, 0) DESC, ts DESC
    LIMIT 1 BY trace_id
    LIMIT ${2 * EXAMPLES}
  `)
  if (rows.length === 0) return []
  const requests = await tracesOf(
    clickhouse,
    projectId,
    rows.map((row) => row.trace_id),
  )
  const requestOf = new Map(requests.map((request) => [request.id, request]))
  return rows
    .flatMap(({ ts, value, attributes, trace_id, span_id }) => {
      const request = requestOf.get(trace_id)
      return request ? { ts, value, attributes, spanId: span_id || null, request } : []
    })
    .slice(0, EXAMPLES)
}

export async function metricOf(
  { clickhouse, postgres }: { clickhouse: ClickHouse; postgres: Database },
  projectId: string,
  name: string,
  { range, by: requested, ...place }: MetricQuery,
): Promise<MetricDetail | null> {
  const window = barsOf(range)
  const described = await describe(clickhouse, projectId, name, place, window)
  if (!described) return null
  const { kind, dimensions } = described
  const known = requested === 'none' || (requested && dimensions.includes(requested))
  // The average memory of two different services describes neither of them, and the same goes for two environments
  const apart = ['service', 'environment'].find((dimension) => dimensions.includes(dimension))
  const by = known ? requested : (apart ?? 'none')
  const [rows, deploys, examples] = await Promise.all([
    talliesOf(clickhouse, projectId, { ...place, metric: name, by }, window),
    deploysDuring(postgres, projectId, window, place),
    examplesOf(clickhouse, projectId, name, place, window),
  ])
  const groups = linesOf(rows)
  const hasBuckets = rows.some((row) => Object.keys(row.buckets).length > 0)
  const lines =
    by === 'none' && hasBuckets
      ? PERCENTILES.map((percentile) => lineOf(`p${percentile * 100}`, kind, rows, window, percentile))
      : groups.map(([line, tallies]) => lineOf(line, kind, tallies, window))
  return {
    name,
    ...described,
    by,
    from: window.from,
    bucketMs: window.bucketMs,
    completeUntil: window.completeUntil,
    lines,
    hidden: (rows[0]?.lines ?? 0) - groups.length,
    deploys,
    examples,
  }
}

import { type ClickHouse, compiled, param } from '@vittas/clickhouse'
import type { TraceMetrics } from '@vittas/contracts'

/** Apps send their metrics once or twice a minute, so a reading that covers the request is never further away */
const NEARBY_MS = 2 * 60_000
/** A measurement is sent with the next point of its metric, or a little later when the app has to try again */
const SENT_WITHIN_MS = 5 * 60_000
const DAY = 24 * 60 * 60_000

/** One process that worked on the trace, and from when to when */
type Run = { service: string; environment: string; instance: string; started: number; ended: number }

/** Several requests of one trace can end up in the same process */
const runsOf = ({ query }: ClickHouse, projectId: string, traceId: string) =>
  query.query<Run>(compiled`
    SELECT
      service, environment, instance,
      min(toUnixTimestamp64Milli(start_time)) AS started,
      toInt64(max(toUnixTimestamp64Milli(start_time) + duration_ms + ifNull(stream_ms, 0))) AS ended
    FROM requests
    WHERE project_id = ${param('UUID', projectId)} AND trace_id = ${traceId}
    GROUP BY service, environment, instance
    ORDER BY started, service, instance
  `)

type MeasuredRow = Omit<TraceMetrics['measured'][number], 'spanId'> & { span_id: string }

/** What the code of the app measured during this trace. An app can send the same measurement again with every point. */
async function measuredIn(
  { query }: ClickHouse,
  projectId: string,
  traceId: string,
  runs: Run[],
): Promise<TraceMetrics['measured']> {
  const from = Math.min(...runs.map(({ started }) => started))
  const to = Math.max(...runs.map(({ ended }) => ended)) + SENT_WITHIN_MS
  const rows = await query.query<MeasuredRow>(compiled`
    SELECT DISTINCT
      metric AS name, description, unit, service, attributes,
      toUnixTimestamp64Milli(e.time) AS ts, e.value AS value, e.span_id AS span_id
    FROM metric_points ARRAY JOIN exemplars AS e
    WHERE project_id = ${param('UUID', projectId)}
      AND time >= fromUnixTimestamp64Milli(${param('Int64', from)})
      AND time < fromUnixTimestamp64Milli(${param('Int64', to)})
      AND has(exemplars.trace_id, ${traceId})
      AND e.trace_id = ${traceId}
    ORDER BY ts, name
  `)
  return rows.map(({ span_id, ...row }) => ({ ...row, spanId: span_id || null }))
}

type Reading = [ts: number, value: number]

/** The highest reading that covers this time. A reading is about the time before it, so the first one after the end counts too. */
function during(readings: Reading[], { started, ended }: Run) {
  const sorted = readings.toSorted(([a], [b]) => a - b)
  const after = sorted.findIndex(([ts]) => ts > ended)
  const covering = sorted.slice(0, after === -1 ? undefined : after + 1).filter(([ts]) => ts >= started)
  // The process has not reported since, because the request just ended or the process did
  const known = covering.length > 0 ? covering : sorted.slice(-1)
  return Math.max(...known.map(([, value]) => value))
}

type ReadingRow = Omit<TraceMetrics['processes'][number]['readings'][number], 'value'> & {
  readings: Reading[]
}

/** Some apps send dozens of parts, such as one for each part of the heap, and only the highest one can be the trouble */
function highestOf(parts: TraceMetrics['processes'][number]['readings']) {
  const highest = parts.reduce((a, b) => (b.value > a.value ? b : a))
  return parts.length > 1 ? highest : { ...highest, attributes: {} }
}

/** What the process measured about itself while it worked on the trace, such as its memory. One reading for each metric. */
async function processOf({ query }: ClickHouse, projectId: string, run: Run) {
  const { service, environment, instance, started, ended } = run
  const rows = await query.query<ReadingRow>(compiled`
    WITH
      reported AS (
        SELECT metric, description, unit, kind, attributes, instance, time, value
        FROM metric_points
        WHERE project_id = ${param('UUID', projectId)}
          AND service = ${service}
          AND environment = ${environment}
          AND time >= fromUnixTimestamp64Milli(${param('Int64', started - DAY)})
          AND time < fromUnixTimestamp64Milli(${param('Int64', ended + NEARBY_MS)})
      ),
      points AS (
        SELECT metric, description, unit, attributes, instance, time, value
        FROM reported
        WHERE kind = 'gauge'
        UNION ALL
        SELECT metric, any(description), any(unit), CAST(map(), 'Map(String, String)'), instance, time, sum(value)
        FROM reported
        WHERE kind = 'amount'
        GROUP BY metric, instance, time
      )
    SELECT
      metric AS name, any(p.description) AS description, any(p.unit) AS unit, attributes,
      groupArrayIf(
        (toUnixTimestamp64Milli(time), value),
        instance = ${instance} AND time >= fromUnixTimestamp64Milli(${param('Int64', started - NEARBY_MS)})
      ) AS readings,
      quantileIf(0.5)(value, time < fromUnixTimestamp64Milli(${param('Int64', started)})) AS usual
    FROM points AS p
    GROUP BY metric, attributes
    HAVING notEmpty(readings)
    ORDER BY name, toString(attributes)
  `)
  const parts = rows.map(({ readings, ...row }) => ({ ...row, value: during(readings, run) }))
  return {
    service,
    instance,
    readings: [...Map.groupBy(parts, ({ name }) => name).values()].map(highestOf),
  }
}

/** Everything that was measured while one request ran: by its own code, and by the processes that handled it */
export async function traceMetricsOf(
  clickhouse: ClickHouse,
  projectId: string,
  traceId: string,
): Promise<TraceMetrics> {
  const runs = await runsOf(clickhouse, projectId, traceId)
  if (runs.length === 0) return { measured: [], processes: [] }
  const [measured, processes] = await Promise.all([
    measuredIn(clickhouse, projectId, traceId, runs),
    // Without a name for the process, nothing says which readings are its own
    Promise.all(runs.filter(({ instance }) => instance).map((run) => processOf(clickhouse, projectId, run))),
  ])
  return { measured, processes: processes.filter(({ readings }) => readings.length > 0) }
}

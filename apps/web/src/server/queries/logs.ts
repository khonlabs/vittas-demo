import { type ClickHouse, count, instant, rawAs } from '@vitthas/clickhouse'
import type { Log, LogFilter, LogsPage, LogVolume, TraceLogs } from '@vitthas/contracts'
import type { TimeBuckets, Window } from '@vitthas/core'
import { LOG_LEVELS, type LogLevel } from '@vitthas/semantics'
import { slotOf } from './window'

const PAGE_SIZE = 100
/** A request that writes more than this is stuck in a loop, and nobody reads that many lines of one request */
const MAX_TRACE_LOGS = 500

const atLeast = (level: LogLevel) => LOG_LEVELS.slice(LOG_LEVELS.indexOf(level))
const oneOf = (levels: readonly LogLevel[]) => `level IN (${levels.map((level) => `'${level}'`).join(', ')})`

type Selection = LogFilter & { service?: string }

/** The logs that match the filters. The chart and the list both start here, so they always agree. */
export const selectLogs =
  ({ query }: ClickHouse, projectId: string, { service, level, q }: Selection, { from, to }: Window) =>
  () => {
    let rows = query
      .table('logs')
      .where('project_id', 'eq', projectId)
      .where('time', 'gte', instant(from))
      .where('time', 'lt', instant(to))
    if (service) rows = rows.where('service', 'eq', service)
    if (level) rows = rows.where('level', 'in', atLeast(level))
    if (q)
      rows = rows.where((is) => {
        const separator = is.value('\n')
        const everything = is.fn(
          'concat',
          'message',
          separator,
          'logger',
          separator,
          is.fn('arrayStringConcat', is.fn('mapValues', 'attributes'), separator),
        )
        return is.fn('greater', is.fn('positionCaseInsensitiveUTF8', everything, is.value(q)), 0)
      })
    return rows
  }
type Rows = ReturnType<typeof selectLogs>

const COLUMNS = [
  // Seconds would lose the order of lines written in the same millisecond
  rawAs<number, 'micros'>('toUnixTimestamp64Micro(time)', 'micros'),
  'level',
  'service',
  'service_version',
  'logger',
  'message',
  'trace_id',
  'span_id',
  'attributes',
] as const

type Row = {
  micros: number
  level: string
  service: string
  service_version: string
  logger: string
  message: string
  trace_id: string
  span_id: string
  attributes: Record<string, string>
}

const toLog = (row: Row): Log => ({
  ts: row.micros / 1000,
  level: row.level as LogLevel,
  service: row.service,
  version: row.service_version,
  logger: row.logger,
  message: row.message,
  traceId: row.trace_id || null,
  spanId: row.span_id || null,
  attributes: row.attributes,
})

export async function logPageOf(rows: Rows, requested: number, pageSize = PAGE_SIZE): Promise<LogsPage> {
  const [size] = await rows()
    .select([count('total')])
    .execute()
  const total = size?.total ?? 0
  // Logs can expire while the page is open, so go back to the last page that still exists
  const page = Math.min(requested, Math.max(1, Math.ceil(total / pageSize)))
  const found = await rows()
    .select([...COLUMNS])
    .orderBy('time', 'DESC')
    .limit(pageSize)
    .offset((page - 1) * pageSize)
    .execute()
  return { total, page, pageSize, items: found.map(toLog) }
}

export async function logVolumeOf(rows: Rows, window: TimeBuckets): Promise<LogVolume> {
  const found = await rows()
    .select([
      rawAs<number, 'slot'>(slotOf('time', window), 'slot'),
      count('total'),
      count('warnings', oneOf(['warn'])),
      count('errors', oneOf(atLeast('error'))),
    ])
    .groupBy('slot')
    .execute()
  const bySlot = new Map(found.map((row) => [row.slot, row]))
  return {
    bucketMs: window.bucketMs,
    buckets: Array.from({ length: window.buckets }, (_, slot) => {
      const row = bySlot.get(slot)
      return {
        ts: window.from + slot * window.bucketMs,
        count: row?.total ?? 0,
        warnings: row?.warnings ?? 0,
        errors: row?.errors ?? 0,
      }
    }),
  }
}

/** In the order they were written, because people read what one request did from start to end */
export async function traceLogsOf(
  { query }: ClickHouse,
  projectId: string,
  traceId: string,
): Promise<TraceLogs> {
  const rows = () => query.table('logs').where('project_id', 'eq', projectId).where('trace_id', 'eq', traceId)
  const [[size], found] = await Promise.all([
    rows()
      .select([count('total')])
      .execute(),
    rows()
      .select([...COLUMNS])
      .orderBy('time')
      .limit(MAX_TRACE_LOGS)
      .execute(),
  ])
  return { total: size?.total ?? 0, items: found.map(toLog) }
}

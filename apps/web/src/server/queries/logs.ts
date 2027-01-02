import { type ClickHouse, count, instant, rawAs } from '@vittas/clickhouse'
import type {
  Log,
  LogError,
  LogFilter,
  LogsPage,
  LogVolume,
  Page,
  PageAddress,
  ScopeQuery,
  TraceLogs,
} from '@vittas/contracts'
import type { TimeBuckets, Window } from '@vittas/core'
import { LOG_LEVELS, type LogLevel } from '@vittas/semantics'
import { type Order, pageOfList, placeOf } from './page'
import { TRACE_ID } from './requests'
import { slotOf } from './window'

const PAGE_SIZE = 100
const LOGS_BEFORE_ERROR = 20
/** Outside a request nothing says which logs belong to the error, so only the ones right before it count */
const RIGHT_BEFORE_MS = 60_000
/** A request that writes more than this is stuck in a loop, and nobody reads that many lines of one request */
const MAX_TRACE_LOGS = 500

const atLeast = (level: LogLevel) => LOG_LEVELS.slice(LOG_LEVELS.indexOf(level))
const oneOf = (levels: readonly LogLevel[]) => `level IN (${levels.map((level) => `'${level}'`).join(', ')})`

type Selection = LogFilter & Omit<ScopeQuery, 'range'>

/** The logs that match the filters. The chart and the list both start here, so they always agree. */
export const selectLogs =
  (
    { query }: ClickHouse,
    projectId: string,
    { environment, service, level, q }: Selection,
    { from, to }: Window,
  ) =>
  () => {
    let rows = query
      .table('logs')
      .where('project_id', 'eq', projectId)
      .where('time', 'gte', instant(from))
      .where('time', 'lt', instant(to))
    if (environment) rows = rows.where('environment', 'eq', environment)
    if (service) rows = rows.where('service', 'eq', service)
    if (level) rows = rows.where('level', 'in', atLeast(level))
    if (q && TRACE_ID.test(q)) rows = rows.where('trace_id', 'eq', q.toLowerCase())
    else if (q)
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
  'environment',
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
  environment: string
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
  environment: row.environment,
  logger: row.logger,
  message: row.message,
  traceId: row.trace_id || null,
  spanId: row.span_id || null,
  attributes: row.attributes,
})

/** Lines of the same microsecond, which is as exact as a log is */
const LINE = 'hex(cityHash64(level, service, logger, message, trace_id, span_id, attributes))'

const NEWEST_FIRST: Order<'time'> = {
  column: 'time',
  asNumber: 'toUnixTimestamp64Micro(time)',
  fromNumber: (value) => `fromUnixTimestamp64Micro(toInt64(${value}))`,
  tie: LINE,
  direction: 'DESC',
}

export async function logPageOf(rows: Rows, address?: PageAddress, pageSize = PAGE_SIZE): Promise<Page<Log>> {
  const meeting = (condition?: string) => (condition ? rows().where((is) => is.raw(condition)) : rows())
  const page = await pageOfList({
    order: NEWEST_FIRST,
    address,
    pageSize,
    async count(condition) {
      const [found] = await meeting(condition)
        .select([count('total')])
        .execute()
      return found?.total ?? 0
    },
    read: ({ condition, limit, offset }) =>
      meeting(condition)
        .select([...COLUMNS, ...placeOf(NEWEST_FIRST)])
        .orderBy('time', 'DESC')
        .orderBy('tie', 'DESC')
        .limit(limit)
        .offset(offset)
        .execute(),
  })
  return { ...page, items: page.items.map(toLog) }
}

/** Adds the error of its request to each line, so people get from what the app wrote to why it failed. An error in the step that wrote the line comes first. */
export async function withErrors(
  { query }: ClickHouse,
  projectId: string,
  page: Page<Log>,
): Promise<LogsPage> {
  const traceIds = [...new Set(page.items.flatMap(({ traceId }) => traceId ?? []))]
  const errors =
    traceIds.length > 0
      ? await query
          .table('exceptions')
          .select(['trace_id', 'span_id', 'fingerprint', 'type'])
          .where('project_id', 'eq', projectId)
          .where('trace_id', 'in', traceIds)
          .orderBy('time')
          .execute()
      : []
  const byTrace = Map.groupBy(errors, (error) => error.trace_id)
  const errorOf = ({ traceId, spanId }: Log): LogError | null => {
    const inRequest = byTrace.get(traceId ?? '') ?? []
    const found = inRequest.find((error) => error.span_id === spanId) ?? inRequest[0]
    return found ? { fingerprint: found.fingerprint, type: found.type } : null
  }
  return { ...page, items: page.items.map((log) => ({ ...log, requestError: errorOf(log) })) }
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
    completeUntil: window.completeUntil,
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

type Moment = {
  ts: number
  traceId: string
  service: string
  version: string
  environment: string
  /** False when it happened outside a request or job */
  inRequest: boolean
}

/** The last things the app wrote until this moment, in order: the logs of the request, or else what the service wrote outside of requests. */
export async function logsBefore(
  { query }: ClickHouse,
  projectId: string,
  { ts, traceId, service, version, environment, inRequest }: Moment,
): Promise<Log[]> {
  let rows = query
    .table('logs')
    .where('project_id', 'eq', projectId)
    // The moment has no microseconds, so a log from the same millisecond may look later
    .where('time', 'lt', instant(ts + 1))
  rows = inRequest
    ? rows.where('trace_id', 'eq', traceId)
    : rows
        .where('time', 'gte', instant(ts - RIGHT_BEFORE_MS))
        .where('trace_id', 'in', ['', traceId])
        .where('service', 'eq', service)
        .where('service_version', 'eq', version)
        .where('environment', 'eq', environment)
  const found = await rows
    .select([...COLUMNS])
    .orderBy('time', 'DESC')
    .limit(LOGS_BEFORE_ERROR)
    .execute()
  return found.map(toLog).reverse()
}

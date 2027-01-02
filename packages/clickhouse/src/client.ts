import { Readable } from 'node:stream'
import {
  type ClickHouseClient,
  ClickHouseError,
  ClickHouseLogLevel,
  type ClickHouseSettings,
  createClient,
} from '@clickhouse/client'
import { createQueryBuilder, logger } from '@hypequery/clickhouse'
import type { TelemetryRows } from './rows'
import type { IntrospectedSchema } from './schema.generated'

export type ClickHouseOptions = { url: string; username: string; password: string; database: string }

/** The same settings in every process. Durations and counts fit exactly in a number, so they need not arrive as text. */
const SETTINGS = {
  output_format_json_quote_64bit_integers: 0,
  date_time_input_format: 'best_effort',
  // The worker asks all day long. A history of every query takes more disk than the traces of a small team, and only slow ones are worth finding.
  log_queries_min_query_duration_ms: 1000,
} as const

// hypequery prints every SQL statement to the console by default
logger.configure({ level: 'error', enabled: false })

/**
 * How long ClickHouse may take to answer. An INSERT on a slow disk gets much longer, because giving up and sending the same rows again
 * only adds to what it has to do. Waiting is safe, and whoever stops earlier passes a signal.
 *
 * ClickHouse doesn't notice that nobody waits for an answer any more, and goes on reading. So a question also tells it to stop, a
 * little before we do. An export takes as long as somebody reads it, and deleting has to get to its end.
 */
const STOPS_AT = 0.95
const TIMEOUTS = { queryMs: 30_000, insertMs: 5 * 60_000 }
/** For migrations. One that is given up begins again at the next start, so with a large table it would never get to its end. */
export const NO_TIME_LIMIT = { queryMs: 0, insertMs: 0 }

type InsertOptions = {
  /** Sending a batch again with the same token adds no duplicate rows, so it is safe to retry without knowing whether it worked */
  token?: string
  signal?: AbortSignal
}

/** The data itself is malformed, so no retry will help, unlike a database that is briefly unavailable */
export const isInvalidData = (error: unknown) =>
  error instanceof ClickHouseError && /^(CANNOT_PARSE_|INCORRECT_DATA$)/.test(error.type ?? '')

/** A question had more to read than fits in its time, so asking the same again only costs the database the same again */
export const isTooSlow = (error: unknown) =>
  // hypequery puts an error of its own around that of a statement written by hand
  [error, error instanceof Error ? error.cause : null].some(
    (one) => one instanceof ClickHouseError && one.type === 'TIMEOUT_EXCEEDED',
  )

/** ClickHouse stores nothing more until there is space. It stops before the disk is completely full, so deleting still works. */
export const isDiskFull = (error: unknown) =>
  error instanceof ClickHouseError && error.type === 'NOT_ENOUGH_SPACE'

export function connectClickHouse(options: ClickHouseOptions, { queryMs, insertMs } = TIMEOUTS) {
  const connect = (timeoutMs: number, settings: ClickHouseSettings = {}): ClickHouseClient =>
    createClient({
      ...options,
      request_timeout: timeoutMs,
      clickhouse_settings: { ...SETTINGS, ...settings },
      // Every error is already passed to the caller, which logs it
      log: { level: ClickHouseLogLevel.OFF },
    })
  /** For everything that is not a question, such as an export, a migration or deleting old data */
  const client = connect(queryMs)
  const questions = connect(queryMs, { max_execution_time: (queryMs * STOPS_AT) / 1000 })
  const inserts = connect(insertMs)
  /** Every query goes through hypequery, so user input is always a parameter and never joined into SQL */
  const query = createQueryBuilder<IntrospectedSchema>({
    client: questions,
    parameterBinding: 'server',
    // Otherwise hypequery overrides SETTINGS and sends counts as text
    integerJsonEncoding: 'server-default',
  })
  /** Takes rows that are JSON already, one on each line */
  const insertLines = async (
    table: keyof TelemetryRows,
    lines: string[],
    { token = crypto.randomUUID(), signal }: InsertOptions = {},
  ) => {
    if (lines.length === 0) return
    const { stream } = await inserts.exec({
      query: `INSERT INTO ${table} FORMAT JSONEachRow`,
      values: Readable.from([Buffer.from(lines.join('\n'))]),
      abort_signal: signal,
      // The caller already batches, so letting the database wait and batch again only slows it down
      clickhouse_settings: { async_insert: 0, insert_deduplication_token: token },
    })
    // The connection is free again once the answer was read
    stream.resume()
  }
  /** Row types are tied to the table name, so writing to the wrong table fails the type check */
  const insert = <T extends keyof TelemetryRows>(table: T, rows: TelemetryRows[T], options?: InsertOptions) =>
    insertLines(
      table,
      rows.map((row) => JSON.stringify(row)),
      options,
    )
  const close = async () => {
    await Promise.all([client.close(), questions.close(), inserts.close()])
  }
  return { client, inserts, query, insert, insertLines, close }
}
export type ClickHouse = ReturnType<typeof connectClickHouse>
export type ClickHouseQuery = ClickHouse['query']

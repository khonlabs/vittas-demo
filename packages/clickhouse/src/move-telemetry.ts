import { Readable } from 'node:stream'
import { EXCEPTION_TAG_HEADER_NAME } from '@clickhouse/client'
import type { ClickHouse } from './client'

/* Moves whole tables as JSON lines, without reading them in JavaScript. */

/** One part in an export and one insert in an import. Larger ones need more memory in both databases. */
const PART_BYTES = 16 * 1024 * 1024
const NEW_LINE = 10

const settings = {
  // NaN and Infinity would become null
  output_format_json_quote_denormals: 1,
} as const

/** Every row of one project, in parts that end with a whole row */
export async function* readTelemetry(
  { client }: ClickHouse,
  table: string,
  projectId: string,
): AsyncGenerator<Buffer> {
  const { stream, response_headers } = await client.exec({
    query: `SELECT * FROM ${table} WHERE project_id = {projectId: UUID} FORMAT JSONEachRow`,
    query_params: { projectId },
    clickhouse_settings: settings,
  })
  // When a query fails halfway, ClickHouse has already answered 200. It then writes the error after the rows, next to this tag.
  const tag = response_headers[EXCEPTION_TAG_HEADER_NAME]
  const checked = (part: Buffer) => {
    if (typeof tag === 'string' && part.includes(tag))
      throw new Error(`Reading ${table} failed: ${part.toString().split('\n').slice(-5).join('\n')}`)
    return part
  }
  let waiting: Buffer[] = []
  let size = 0
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    waiting.push(chunk)
    size += chunk.length
    if (size < PART_BYTES || !chunk.includes(NEW_LINE)) continue
    const all = checked(Buffer.concat(waiting))
    const end = all.lastIndexOf(NEW_LINE) + 1
    yield all.subarray(0, end)
    waiting = [all.subarray(end)]
    size = all.length - end
  }
  if (size > 0) yield checked(Buffer.concat(waiting))
}

export async function writeTelemetry({ client }: ClickHouse, table: string, rows: Uint8Array) {
  const { stream } = await client.exec({
    query: `INSERT INTO ${table} FORMAT JSONEachRow`,
    values: Readable.from([rows]),
    clickhouse_settings: {
      async_insert: 0,
      // Old data is spread over more days than the 100 that one insert may touch
      max_partitions_per_insert_block: '0',
      // Two parts with the same rows are both real
      insert_deduplicate: 0,
    },
  })
  stream.resume()
}

type Column = { table: string; type: string }

/**
 * Makes an empty database ready for rows that are written table by table: the views must not count them a second time,
 * and every row is marked with the time of the import. Returns what turns the views on again.
 */
export async function prepareForImport({ client }: ClickHouse) {
  const read = async <T>(query: string) => (await client.query({ query, format: 'JSONEachRow' })).json<T>()
  const views = await read<{ name: string }>(
    `SELECT name FROM system.tables WHERE database = currentDatabase() AND engine = 'MaterializedView'`,
  )
  const columns = await read<Column>(
    `SELECT table, type FROM system.columns WHERE database = currentDatabase() AND name = 'imported_at'`,
  )
  for (const { name } of views) await client.command({ query: `DETACH TABLE ${name}` })
  for (const { table, type } of columns)
    await client.command({
      query: `ALTER TABLE ${table} MODIFY COLUMN imported_at ${type} MATERIALIZED now('UTC')`,
    })
  return async () => {
    for (const { name } of views) await client.command({ query: `ATTACH TABLE ${name}` })
  }
}

/** Adds a table of another database on the same server to the one with the same name. It copies no data, so its size does not matter. */
export const attachTelemetry = ({ client }: ClickHouse, table: string, database: string) =>
  client.command({ query: `ALTER TABLE ${table} ATTACH PARTITION ALL FROM ${database}.${table}` })

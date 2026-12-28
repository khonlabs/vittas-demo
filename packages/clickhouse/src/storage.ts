import type { Disk, StoredPart, StoredTable } from '@vittas/contracts'
import { DAY_MS, dayOf } from '@vittas/core'
import type { ClickHouse } from './client'

/** How many days one partition of each table has. It must match PARTITION BY in the migrations. */
const PARTITION_DAYS: Record<StoredTable, number> = {
  spans: 1,
  requests: 1,
  logs: 1,
  exceptions: 1,
  metric_points: 1,
  request_stats_1m: 7,
}

/** What every table has of each day, and how much of the disk it takes. Reads no telemetry, so it is quick however much there is. */
export async function storedParts({ client }: ClickHouse): Promise<StoredPart[]> {
  const result = await client.query({
    query: `
      SELECT table, partition AS day, sum(bytes_on_disk) AS bytes
      FROM system.parts
      WHERE database = currentDatabase() AND active AND table IN {tables: Array(String)}
      GROUP BY table, day
      ORDER BY day, table`,
    query_params: { tables: Object.keys(PARTITION_DAYS) },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ table: StoredTable; day: string; bytes: number }>()
  return rows.map(({ table, day, bytes }) => {
    const from = Date.parse(day)
    return { table, from, to: from + PARTITION_DAYS[table] * DAY_MS, bytes }
  })
}

/** Deletes whole partitions, which takes no longer for a large one. ClickHouse frees the disk about 8 minutes later. */
export async function deleteParts({ client }: ClickHouse, parts: StoredPart[]) {
  for (const { table, from } of parts)
    await client.command({
      query: `ALTER TABLE ${table} DROP PARTITION {day: String}`,
      query_params: { day: dayOf(from) },
      // ClickHouse refuses to drop more than 50 GB at once unless told otherwise
      clickhouse_settings: { max_partition_size_to_drop: '0' },
    })
}

/** Deletes what these partitions of one table have of every project that is not in `kept` */
export async function deleteOthers(
  { client }: ClickHouse,
  table: StoredTable,
  { parts, kept }: { parts: StoredPart[]; kept: string[] },
) {
  const partitionOf = ({ from }: StoredPart) => dayOf(from).replaceAll('-', '')
  const found = await client.query({
    query: `
      SELECT DISTINCT _partition_id AS partition FROM ${table}
      WHERE _partition_id IN {partitions: Array(String)} AND project_id NOT IN {kept: Array(UUID)}`,
    query_params: { partitions: parts.map(partitionOf), kept },
    format: 'JSONEachRow',
  })
  // Deleting rows writes to the table even when there is nothing to delete
  for (const { partition } of await found.json<{ partition: string }>())
    await client.command({
      query: `DELETE FROM ${table} IN PARTITION ID {partition: String} WHERE project_id NOT IN {kept: Array(UUID)}`,
      query_params: { partition, kept },
    })
}

/**
 * Deletes groups of errors that last happened before this moment, except those of the projects in `kept`.
 * They are few and small, so their table has no partitions. A group can still be several rows, and only its newest one tells how old it is.
 */
export async function deleteErrorGroups(
  { client }: ClickHouse,
  query_params: { before: number; kept: string[] },
) {
  const old = `
    SELECT project_id, fingerprint FROM error_groups
    WHERE project_id NOT IN {kept: Array(UUID)}
    GROUP BY project_id, fingerprint
    HAVING max(latest).time < fromUnixTimestamp64Milli({before: Int64})`
  const found = await client.query({ query: `${old} LIMIT 1`, query_params, format: 'JSONEachRow' })
  // Deleting rows writes to the table even when there is nothing to delete
  if ((await found.json()).length === 0) return
  await client.command({
    query: `DELETE FROM error_groups WHERE (project_id, fingerprint) IN (${old})`,
    query_params,
  })
}

/** The disk that telemetry is on, with everything else that is on it */
export async function diskOf({ client }: ClickHouse): Promise<Disk> {
  const result = await client.query({
    query: `SELECT total_space AS totalBytes, free_space AS freeBytes FROM system.disks WHERE name = 'default'`,
    format: 'JSONEachRow',
  })
  const [disk] = await result.json<Disk>()
  return disk!
}

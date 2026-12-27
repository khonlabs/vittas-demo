import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ClickHouseClient } from '@clickhouse/client'

/** `days` is how long detailed data is kept. `statsDays` is for numbers over time, which are much smaller. */
export type Retention = { days: number; statsDays: number }

const TTL = {
  requests: ['start_time', 'days'],
  spans: ['start_time', 'days'],
  exceptions: ['time', 'days'],
  request_stats_1m: ['minute', 'statsDays'],
  error_groups: ['latest.time', 'statsDays'],
  logs: ['time', 'days'],
  metric_points: ['time', 'statsDays'],
} as const

/** Splits statements at a ; at the end of a line and drops comments */
const statementsOf = (sql: string) =>
  sql
    .replace(/^--.*$/gm, '')
    .split(/;\s*$/m)
    .map((statement) => statement.trim())
    .filter(Boolean)

/** The names of the migrations that made this database, in order */
export const appliedMigrations = async (client: ClickHouseClient) => {
  const rows = await client.query({
    query: 'SELECT name FROM schema_migrations ORDER BY name',
    format: 'JSONEachRow',
  })
  return (await rows.json<{ name: string }>()).map((row) => row.name)
}

/** The names of all migrations in a folder, in the order they run */
const migrationsIn = async (folder: string) =>
  (await readdir(folder)).filter((name) => name.endsWith('.sql')).sort()

/**
 * Runs SQL files that have not run yet, in order of name. ClickHouse has no DDL transactions,
 * so every statement in a migration must be safe to run again, for example with IF NOT EXISTS.
 */
export async function migrateClickHouse(client: ClickHouseClient, folder: string) {
  await client.command({
    query: `CREATE TABLE IF NOT EXISTS schema_migrations (name String, applied_at DateTime DEFAULT now())
            ENGINE = MergeTree ORDER BY name`,
  })
  const applied = new Set(await appliedMigrations(client))
  const pending = (await migrationsIn(folder)).filter((name) => !applied.has(name))
  for (const name of pending) {
    for (const query of statementsOf(await readFile(join(folder, name), 'utf8')))
      await client.command({ query })
    await client.insert({ table: 'schema_migrations', values: [{ name }], format: 'JSONEachRow' })
  }
  return pending
}

/**
 * Retention changes with the variable and a restart. Expired partitions are dropped whole, so this costs little.
 * It counts from the import for data that came from an export.
 */
export async function applyRetention(
  client: ClickHouseClient,
  retention: Retention,
  { existing = false } = {},
) {
  for (const [table, [column, age]] of Object.entries(TTL)) {
    await client.command({
      query: `ALTER TABLE ${table} MODIFY TTL toDateTime(greatest(${column}, imported_at)) + INTERVAL ${Math.trunc(retention[age])} DAY`,
      // Working it out again for data that is already there reads all of it
      clickhouse_settings: { materialize_ttl_after_modify: existing ? 1 : 0, mutations_sync: '1' },
    })
  }
}

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ClickHouseClient } from '@clickhouse/client'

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

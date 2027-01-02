import { existsSync } from 'node:fs'
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type ClickHouse,
  connectClickHouse,
  NO_TIME_LIMIT,
  removeTelemetry,
  turnOffViews,
} from '@vittas/clickhouse'
import { migrateClickHouse } from '@vittas/clickhouse/migrate'
import type { ExportManifest } from '@vittas/contracts'
import { connectPostgres, type Database, schema } from '@vittas/postgres'
import { migratePostgres } from '@vittas/postgres/migrate'
import { EmptyFilter, eq, sql } from 'drizzle-orm'
import type { Context } from '../context'
import { NewerExportError } from '../errors'

const { telemetryImport } = schema

type Migrations = ExportManifest['migrations']

/** The build moves this file, but `packages` is in the same place above it in the repository and in the image */
export function findMigrations(from = import.meta.dirname): { postgres: string; clickhouse: string } {
  const packages = join(from, 'packages')
  if (!existsSync(join(packages, 'postgres/migrations'))) return findMigrations(join(from, '..'))
  return {
    postgres: join(packages, 'postgres/migrations'),
    clickhouse: join(packages, 'clickhouse/migrations'),
  }
}

/** A migration that is not here was made by a version that this one does not know */
export async function requireKnown({ postgres, clickhouse }: Migrations) {
  const folders = findMigrations()
  const known = new Set((await Promise.all([readdir(folders.postgres), readdir(folders.clickhouse)])).flat())
  if ([...postgres, ...clickhouse].some((name) => !known.has(name))) throw new NewerExportError()
}

/** What the names of all scratch databases start with. The rest is the ID of their import, because several can run at once. */
function prefixesOf({ addresses }: Context) {
  const postgres = new URL(addresses.postgres).pathname.slice(1)
  return { postgres: `${postgres}_import_`, clickhouse: `${addresses.clickhouse.database}_import_` }
}

/** Telemetry without its projects. The worker leaves it alone, because a running import looks the same. */
async function removeUnfinished({ postgres, clickhouse }: Context, id?: string) {
  const unfinished = await postgres.query.telemetryImport.findMany({
    where: { id: id ?? EmptyFilter, isFinished: false },
  })
  for (const row of unfinished) {
    await removeTelemetry(clickhouse, row.projects)
    await postgres.delete(telemetryImport).where(eq(telemetryImport.id, row.id))
  }
}

const dropPostgres = ({ postgres }: Context, name: string) =>
  postgres.execute(sql`drop database if exists ${sql.identifier(name)} with (force)`)
const dropClickHouse = ({ clickhouse }: Context, name: string) =>
  clickhouse.client.command({ query: `DROP DATABASE IF EXISTS ${name} SYNC` })

/** Removes what every import left behind when the process ended in the middle of it. None may be running. */
export async function dropScratches(context: Context) {
  await removeUnfinished(context)
  const prefix = prefixesOf(context)
  const databases: { name: string }[] = await context.postgres.execute(
    sql`select datname as name from pg_database where starts_with(datname, ${prefix.postgres})`,
  )
  const found = await context.clickhouse.client.query({
    query: 'SELECT name FROM system.databases WHERE startsWith(name, {prefix: String})',
    query_params: { prefix: prefix.clickhouse },
    format: 'JSONEachRow',
  })
  for (const { name } of databases) await dropPostgres(context, name)
  for (const { name } of await found.json<{ name: string }>()) await dropClickHouse(context, name)
}

/** The tables that the data in a file was made for */
async function createTables(postgres: Database, clickhouse: ClickHouse, migrations: Migrations) {
  const folders = findMigrations()
  const older = await mkdtemp(join(tmpdir(), 'vittas-import-'))
  try {
    for (const store of ['postgres', 'clickhouse'] as const)
      for (const migration of migrations[store])
        await cp(join(folders[store], migration), join(older, store, migration), { recursive: true })
    await Promise.all([
      migratePostgres(postgres, join(older, 'postgres')),
      migrateClickHouse(clickhouse.client, join(older, 'clickhouse')),
    ])
  } finally {
    await rm(older, { recursive: true })
  }
}

/**
 * Empty databases next to the real ones, with the tables that the data in the file was made for.
 * `upgrade` then runs the migrations that came later, the same ones that update an installation. So an old file needs no code of its own.
 */
export async function createScratch(context: Context, id: string, migrations: Migrations) {
  const prefix = prefixesOf(context)
  // PostgreSQL cuts off names after 63 characters
  const suffix = id.slice(0, 8)
  const [name, database] = [`${prefix.postgres}${suffix}`, `${prefix.clickhouse}${suffix}`]
  await Promise.all([
    context.postgres.execute(sql`create database ${sql.identifier(name)}`),
    context.clickhouse.client.command({ query: `CREATE DATABASE ${database}` }),
  ])
  const address = new URL(context.addresses.postgres)
  address.pathname = name
  // Migrations of a large file may take long
  const postgres = connectPostgres(address.href, { max: 1, statementTimeoutMs: 0 })
  const clickhouse = connectClickHouse({ ...context.addresses.clickhouse, database }, NO_TIME_LIMIT)

  /** Says nothing about the import when it fails. The next start of web does it again. */
  async function drop() {
    await Promise.all([postgres.close(), clickhouse.close()])
    try {
      await removeUnfinished(context, id)
      await Promise.all([dropPostgres(context, name), dropClickHouse(context, database)])
    } catch (error) {
      context.log.warn('Could not clean up after an import', { error })
    }
  }

  try {
    await createTables(postgres, clickhouse, migrations)
    const turnOnViews = await turnOffViews(clickhouse)
    return {
      postgres,
      clickhouse,
      database,
      async upgrade() {
        const folders = findMigrations()
        await turnOnViews()
        await Promise.all([
          migratePostgres(postgres, folders.postgres),
          migrateClickHouse(clickhouse.client, folders.clickhouse),
        ])
      },
      drop,
    }
  } catch (error) {
    await drop()
    throw error
  }
}
export type Scratch = Awaited<ReturnType<typeof createScratch>>

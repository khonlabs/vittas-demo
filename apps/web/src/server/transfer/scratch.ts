import { existsSync } from 'node:fs'
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectClickHouse, prepareForImport } from '@vitthas/clickhouse'
import { applyRetention, migrateClickHouse } from '@vitthas/clickhouse/migrate'
import type { ExportManifest } from '@vitthas/contracts'
import { connectPostgres } from '@vitthas/postgres'
import { migratePostgres } from '@vitthas/postgres/migrate'
import { sql } from 'drizzle-orm'
import type { Context } from '../context'
import { NewerExportError } from '../errors'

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

function databasesOf({ addresses }: Context) {
  const postgres = new URL(addresses.postgres)
  const name = `${postgres.pathname.slice(1)}_import`
  postgres.pathname = name
  const clickhouse = { ...addresses.clickhouse, database: `${addresses.clickhouse.database}_import` }
  return { name, postgres: postgres.href, clickhouse }
}

/** Also removes what an import left behind when the process ended in the middle */
export async function dropScratch(context: Context) {
  const { name, clickhouse } = databasesOf(context)
  await Promise.all([
    context.postgres.execute(sql`drop database if exists ${sql.identifier(name)} with (force)`),
    context.clickhouse.client.command({ query: `DROP DATABASE IF EXISTS ${clickhouse.database} SYNC` }),
  ])
}

/**
 * Empty databases next to the real ones, with the tables that the data in the file was made for.
 * `upgrade` then runs the migrations that came later, the same ones that update an installation. So an old file needs no code of its own.
 */
export async function createScratch(context: Context, migrations: Migrations) {
  await dropScratch(context)
  const { name, ...addresses } = databasesOf(context)
  await Promise.all([
    context.postgres.execute(sql`create database ${sql.identifier(name)}`),
    context.clickhouse.client.command({ query: `CREATE DATABASE ${addresses.clickhouse.database}` }),
  ])
  const postgres = connectPostgres(addresses.postgres, { max: 1 })
  const clickhouse = connectClickHouse(addresses.clickhouse)
  const folders = findMigrations()

  const older = await mkdtemp(join(tmpdir(), 'vitthas-import-'))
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
  const turnOnViews = await prepareForImport(clickhouse)

  return {
    postgres,
    clickhouse,
    database: addresses.clickhouse.database,
    async upgrade() {
      await turnOnViews()
      await Promise.all([
        migratePostgres(postgres, folders.postgres),
        migrateClickHouse(clickhouse.client, folders.clickhouse),
      ])
      await applyRetention(clickhouse.client, context.retention, { existing: true })
    },
    async drop() {
      await Promise.all([postgres.close(), clickhouse.close()])
      await dropScratch(context)
    },
  }
}
export type Scratch = Awaited<ReturnType<typeof createScratch>>

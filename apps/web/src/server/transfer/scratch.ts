import { existsSync } from 'node:fs'
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectClickHouse, removeTelemetry, turnOffViews } from '@vittas/clickhouse'
import { migrateClickHouse } from '@vittas/clickhouse/migrate'
import type { ExportManifest } from '@vittas/contracts'
import { connectPostgres, schema } from '@vittas/postgres'
import { migratePostgres } from '@vittas/postgres/migrate'
import { eq, sql } from 'drizzle-orm'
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

function databasesOf({ addresses }: Context) {
  const postgres = new URL(addresses.postgres)
  const name = `${postgres.pathname.slice(1)}_import`
  postgres.pathname = name
  const clickhouse = { ...addresses.clickhouse, database: `${addresses.clickhouse.database}_import` }
  return { name, postgres: postgres.href, clickhouse }
}

/** Telemetry without its projects. The worker leaves it alone, because a running import looks the same. */
async function removeUnfinished({ postgres, clickhouse }: Context) {
  const unfinished = await postgres.query.telemetryImport.findMany({
    where: { projectsToCome: { isNotNull: true } },
  })
  for (const { id, projectsToCome } of unfinished) {
    await removeTelemetry(clickhouse, projectsToCome!)
    await postgres.delete(telemetryImport).where(eq(telemetryImport.id, id))
  }
}

/** Removes everything of an import that is not a part of this installation, also after the process ended in the middle */
export async function dropScratch(context: Context) {
  await removeUnfinished(context)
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
  const turnOnViews = await turnOffViews(clickhouse)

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
    },
    /** Says nothing about the import when it fails. The next import, or the next start of web, does it again. */
    async drop() {
      await Promise.all([postgres.close(), clickhouse.close()])
      await dropScratch(context).catch((error) =>
        context.log.warn('Could not clean up after an import', { error }),
      )
    },
  }
}
export type Scratch = Awaited<ReturnType<typeof createScratch>>

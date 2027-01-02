import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appliedMigrations } from '@vittas/clickhouse/migrate'
import { createTestDatabases } from '@vittas/testing'

test('of two that run at the same time, the second waits for the first and then has nothing to do', async () => {
  const none = await mkdtemp(join(tmpdir(), 'vittas-migrate-'))
  const migrations = { postgres: join(none, 'postgres'), clickhouse: join(none, 'clickhouse') }
  for (const folder of Object.values(migrations)) await mkdir(folder)
  const db = await createTestDatabases({ migrations })

  const start = () =>
    Bun.spawn(['bun', join(import.meta.dir, 'main.ts')], {
      env: { ...process.env, ...db.env },
      stdout: 'ignore',
      stderr: 'inherit',
    })
  const both = [start(), start(), start()]
  expect(await Promise.all(both.map((process) => process.exited))).toEqual([0, 0, 0])
  const applied = await appliedMigrations(db.clickhouse.client)
  expect(new Set(applied).size).toBe(applied.length)
  expect(applied).not.toBeEmpty()

  await db.drop()
  await rm(none, { recursive: true })
}, 60_000)

import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { type ClickHouse, toLogRows } from '@vittas/clickhouse'
import { migrateClickHouse } from '@vittas/clickhouse/migrate'
import { createDisk, type TestDisk } from './disk'
import { createInstallation, type Installation } from './installation'

const MIGRATIONS = join(import.meta.dir, '../../packages/clickhouse/migrations')
/** Linux writes to the disk about 30 seconds later by itself, so nearly all of this is only in memory when the power goes */
const WRITING_MS = 15_000

let disk: TestDisk
let installation: Installation
beforeAll(async () => {
  disk = await createDisk(2_000)
  installation = await createInstallation({ name: 'vittas-power-cut', webPort: 3390, ingestPort: 3391, disk })
}, 60_000)
afterAll(async () => {
  await installation.remove()
  await disk.remove()
}, 60_000)

const line = (projectId: string) =>
  toLogRows(projectId, [
    {
      service: 'shop',
      serviceVersion: '1.0.0',
      environment: 'production',
      timeMs: Date.now(),
      level: 'info',
      logger: '',
      message: 'Order sent',
      traceId: null,
      spanId: null,
      attributes: {},
    },
  ])

const count = async ({ client }: ClickHouse, query: string) => {
  const result = await client.query({ query, format: 'JSONEachRow' })
  const [row] = await result.json<{ count: number }>()
  return row!.count
}

test('after a power cut, ClickHouse opens every table and has all that it confirmed', async () => {
  await installation.compose('up', '--detach', '--wait', 'clickhouse')
  const before = await installation.clickhouse()
  await migrateClickHouse(before.client, MIGRATIONS)
  const projectId = crypto.randomUUID()
  let confirmed = 0
  const end = Date.now() + WRITING_MS
  while (Date.now() < end) {
    await before.insert('logs', line(projectId))
    confirmed++
  }
  disk.cutPower()
  await before.close()
  await installation.compose('kill')
  await installation.compose('down')
  await disk.powerOn()

  await installation.compose('up', '--detach', '--wait', 'clickhouse')
  const after = await installation.clickhouse()
  expect(confirmed).toBeGreaterThan(100)
  expect(await count(after, 'SELECT count() AS count FROM logs')).toBe(confirmed)
  expect(await count(after, `SELECT sum(records) AS count FROM usage_1d WHERE kind = 'log'`)).toBe(confirmed)
  await after.close()
})

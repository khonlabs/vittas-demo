import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import { DEFAULT_RETENTION } from '@vittas/contracts'
import { DAY_MS } from '@vittas/core'
import { saveEarlyDeletion, schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject, requestSpan, storeTrace } from '@vittas/testing'
import type { App } from './app'
import { createTestApp, signUp } from './test-app'

/* The person who installed Vittas looks at the disk and chooses how long data is kept. */

const GB = 1_000_000_000

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let cookie = ''

const storage = () => treaty(app, { headers: { cookie }, parseDate: false }).api.settings.storage

beforeAll(async () => {
  db = await createTestDatabases()
  app = createTestApp(db)
  cookie = await signUp(app)
})
beforeEach(() => db.postgres.delete(schema.retention))
afterAll(() => db.drop())

test('starts with the defaults, and shows what each day takes on the disk', async () => {
  const { project } = await createTestProject(db.postgres)
  await storeTrace(db.clickhouse, project.id, [requestSpan({ startMs: Date.now() - 3 * DAY_MS })])
  const { data } = await storage().get()
  expect(data).toMatchObject({ retention: DEFAULT_RETENTION })
  expect(data!.disk.totalBytes).toBeGreaterThan(data!.disk.freeBytes)
  const [day] = data!.parts.filter(({ table }) => table === 'requests')
  expect(day!.to - day!.from).toBe(DAY_MS)
  expect(day!.from).toBeLessThanOrEqual(data!.at - 3 * DAY_MS)
  expect(day!.bytes).toBeGreaterThan(0)
})

test('saves new settings, and refuses numbers that go before their requests', async () => {
  const input = { detailDays: 14, numberDays: 60, maxBytes: 20 * GB }
  expect((await storage().put(input)).status).toBe(204)
  expect((await storage().get()).data!.retention).toEqual(input)
  expect((await storage().put({ ...input, numberDays: 7 })).status).toBe(422)
  expect((await storage().put({ ...input, maxBytes: 0 })).status).toBe(422)
  expect((await storage().get()).data!.retention).toEqual(input)
})

test('says for 30 days which data went before its time because the disk was nearly full', async () => {
  expect((await storage().get()).data!.earlyDeletion).toBeNull()
  const today = Date.now() - (Date.now() % DAY_MS)
  await saveEarlyDeletion(db.postgres, { before: today - 60 * DAY_MS, bytes: 7 * GB })
  await db.postgres.update(schema.earlyDeletion).set({ createdAt: new Date(Date.now() - 31 * DAY_MS) })
  await saveEarlyDeletion(db.postgres, { before: today - 20 * DAY_MS, bytes: 2 * GB })
  await saveEarlyDeletion(db.postgres, { before: today - 19 * DAY_MS, bytes: GB })
  const { earlyDeletion, at } = (await storage().get()).data!
  expect(earlyDeletion).toMatchObject({ before: today - 19 * DAY_MS, bytes: 3 * GB })
  expect(Math.abs(at - earlyDeletion!.at)).toBeLessThan(10_000)
})

test('only the person who installed Vittas can see or change it', async () => {
  await db.postgres.update(schema.user).set({ isOperator: false })
  expect((await storage().get()).status).toBe(403)
  expect((await storage().put(DEFAULT_RETENTION)).status).toBe(403)
  await db.postgres.update(schema.user).set({ isOperator: true })
})

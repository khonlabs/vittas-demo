import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import { DEFAULT_RETENTION, type Retention } from '@vitthas/contracts'
import { DAY_MS } from '@vitthas/core'
import { schema } from '@vitthas/postgres'
import { createLogger } from '@vitthas/runtime'
import {
  createTestDatabases,
  createTestProject,
  requestSpan,
  storeTrace,
  TEST_SECRET,
} from '@vitthas/testing'
import { createApp } from './app'
import { createAuth } from './auth'

/* The person who installed Vitthas looks at the disk and chooses how long data is kept. */

const GB = 1_000_000_000

let db: Awaited<ReturnType<typeof createTestDatabases>>
let cookie = ''

/** The API as the installation runs it, with what its .env sets */
const storage = (fixedRetention?: Partial<Retention>) => {
  const app = createApp({
    ...db,
    auth: createAuth(db.postgres, { secret: TEST_SECRET }),
    log: createLogger('test'),
    ingestEndpoint: () => '',
    fixedRetention,
  })
  return treaty(app, { headers: { cookie }, parseDate: false }).api.settings.storage
}

beforeAll(async () => {
  db = await createTestDatabases()
  const app = createApp({
    ...db,
    auth: createAuth(db.postgres, { secret: TEST_SECRET }),
    log: createLogger('test'),
    ingestEndpoint: () => '',
  })
  const response = await app.fetch(
    new Request('http://localhost/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Tak',
        email: 'tak@example.com',
        password: 'correct-horse-battery',
        organization: 'Team',
      }),
    }),
  )
  cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
})
beforeEach(() => db.postgres.delete(schema.retention))
afterAll(() => db.drop())

test('starts with the defaults, and shows what each day takes on the disk', async () => {
  const { project } = await createTestProject(db.postgres)
  await storeTrace(db.clickhouse, project.id, [requestSpan({ startMs: Date.now() - 3 * DAY_MS })])
  const { data } = await storage().get()
  expect(data).toMatchObject({ retention: DEFAULT_RETENTION, fixed: [] })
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

test('what .env sets is shown as fixed and wins over what was saved', async () => {
  await storage().put({ detailDays: 14, numberDays: 60, maxBytes: null })
  const { data } = await storage({ detailDays: 90 }).get()
  // The numbers of a request stay at least as long as the request
  expect(data).toMatchObject({
    retention: { detailDays: 90, numberDays: 90, maxBytes: null },
    fixed: ['detailDays'],
  })
})

test('only the person who installed Vitthas can see or change it', async () => {
  await db.postgres.update(schema.user).set({ isOperator: false })
  expect((await storage().get()).status).toBe(403)
  expect((await storage().put(DEFAULT_RETENTION)).status).toBe(403)
  await db.postgres.update(schema.user).set({ isOperator: true })
})

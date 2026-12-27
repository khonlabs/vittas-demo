import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import type { UptimeCheckInput } from '@vitthas/contracts'
import { schema } from '@vitthas/postgres'
import { createLogger } from '@vitthas/runtime'
import { createTestDatabases, createTestProject, TEST_SECRET } from '@vitthas/testing'
import { type App, createApp } from './app'
import { createAuth } from './auth'
import { createIngestEndpoint } from './context'

const MINUTE = 60_000
const SLOT = 30 * MINUTE
const DAY = 24 * 60 * MINUTE
const INPUT: UptimeCheckInput = { url: 'https://shop.example.com/health', intervalMinutes: 5 }

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let cookie = ''
let project: { id: string; slug: string }

const uptime = (slug = project.slug) =>
  treaty(app, { headers: { cookie }, parseDate: false }).api.projects({ project: slug }).uptime
const listed = async () => (await uptime().get()).data!

beforeAll(async () => {
  db = await createTestDatabases()
  app = createApp({
    ...db,
    auth: createAuth(db.postgres, { secret: TEST_SECRET }),
    log: createLogger('test'),
    ingestEndpoint: createIngestEndpoint({ port: 4318 }),
  })
  const signedUp = await app.fetch(
    new Request('http://localhost/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: 'localhost', origin: 'http://localhost' },
      body: JSON.stringify({
        name: 'Dev',
        email: 'dev@example.com',
        password: 'correct-horse-battery',
        organization: 'Team',
      }),
    }),
  )
  cookie = signedUp.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
})
beforeEach(async () => {
  project = (await createTestProject(db.postgres, 'Shop')).project
})
afterAll(() => db.drop())

test('an address can be added once per project, and stays unknown until the worker has checked it', async () => {
  expect((await uptime().post(INPUT)).status).toBe(204)
  const again = await uptime().post({ url: 'HTTPS://shop.example.com:443/health', intervalMinutes: 1 })
  expect(again.error).toMatchObject({
    status: 409,
    value: { detail: 'This project already checks that address.' },
  })
  const checks = await listed()
  expect(checks).toMatchObject([{ ...INPUT, latest: null, uptime: null, downSince: null }])
  expect(checks[0]!.slots).toHaveLength(48)

  const { project: other } = await createTestProject(db.postgres, 'Other shop')
  expect((await uptime(other.slug).post(INPUT)).status).toBe(204)
})

test('the list shows the latest check, the last day by half hour and the share of all checks that were up', async () => {
  await uptime().post(INPUT)
  const id = (await listed())[0]!.id
  const slotStart = Math.floor(Date.now() / SLOT) * SLOT
  const at = (ts: number, result: Partial<typeof schema.uptimeResult.$inferInsert> = {}) => ({
    checkId: id,
    checkedAt: new Date(ts),
    up: true,
    statusCode: 200,
    durationMs: 100,
    ...result,
  })
  await db.postgres.insert(schema.uptimeResult).values([
    // Too old for the chart, but not for the share
    at(slotStart - 3 * DAY),
    at(slotStart - SLOT),
    at(slotStart - SLOT + 5 * MINUTE, { durationMs: 300 }),
    at(slotStart, { up: false, statusCode: null, durationMs: null, error: 'Too many redirects' }),
  ])

  const [check] = await listed()
  expect(check).toMatchObject({
    uptime: 0.75,
    latest: { checkedAt: slotStart, up: false, statusCode: null, error: 'Too many redirects' },
  })
  expect(check!.slots.slice(-3)).toEqual([
    { ts: slotStart - 2 * SLOT, checks: 0, failed: 0, durationMs: null },
    { ts: slotStart - SLOT, checks: 2, failed: 0, durationMs: 200 },
    { ts: slotStart, checks: 1, failed: 1, durationMs: null },
  ])
})

test('deleting a check needs the project it belongs to, and also deletes its results', async () => {
  await uptime().post(INPUT)
  const id = (await listed())[0]!.id
  await db.postgres.insert(schema.uptimeResult).values({ checkId: id, checkedAt: new Date(), up: true })
  const { project: other } = await createTestProject(db.postgres, 'Other shop')
  expect((await uptime(other.slug)({ check: id }).delete()).status).toBe(404)
  expect((await uptime()({ check: id }).delete()).status).toBe(204)
  expect(await listed()).toEqual([])
  expect(await db.postgres.query.uptimeResult.findMany({ where: { checkId: id } })).toEqual([])
})

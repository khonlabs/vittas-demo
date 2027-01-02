import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import { MAX_UPTIME_CHECKS, type UptimeCheckInput } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject } from '@vittas/testing'
import { eq } from 'drizzle-orm'
import type { App } from './app'
import { createTestApp, signUp } from './test-app'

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
  app = createTestApp(db)
  cookie = await signUp(app)
})
beforeEach(async () => {
  // All projects here are in one organization, which can have a limited number of them
  await db.postgres.delete(schema.uptimeCheck)
  project = (await createTestProject(db.postgres, 'Shop')).project
})
afterAll(() => db.drop())

test('an address can be added once per project, and waits until the worker has checked it', async () => {
  expect((await uptime().post(INPUT)).status).toBe(204)
  const again = await uptime().post({ url: 'HTTPS://shop.example.com:443/health', intervalMinutes: 1 })
  expect(again.error).toMatchObject({
    status: 409,
    value: { detail: 'This project already checks that address.' },
  })
  const checks = await listed()
  expect(checks).toMatchObject([{ ...INPUT, status: 'waiting', latest: null, uptime: null, downSince: null }])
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

test('an address is down after its second failed check, and unknown once checks are missing', async () => {
  await uptime().post(INPUT)
  const { id } = (await listed())[0]!
  const now = Date.now()
  const check = async (minutesAgo: number, up: boolean, downSince: Date | null = null) => {
    await db.postgres
      .insert(schema.uptimeResult)
      .values({ checkId: id, checkedAt: new Date(now - minutesAgo * MINUTE), up })
    await db.postgres.update(schema.uptimeCheck).set({ downSince }).where(eq(schema.uptimeCheck.id, id))
    return (await listed())[0]!.status
  }
  expect(await check(20, true)).toBe('unknown')
  expect(await check(5, true)).toBe('up')
  expect(await check(1, false)).toBe('failing')
  expect(await check(0.5, false, new Date(now - MINUTE))).toBe('down')
})

test('an organization can have a limited number of addresses, over all of its projects', async () => {
  await db.postgres.insert(schema.uptimeCheck).values(
    Array.from({ length: MAX_UPTIME_CHECKS - 1 }, (_, i) => ({
      projectId: project.id,
      url: `https://shop.example.com/${i}`,
      intervalMinutes: 5 as const,
    })),
  )
  const { project: other } = await createTestProject(db.postgres, 'Other shop')
  expect((await uptime(other.slug).post(INPUT)).status).toBe(204)
  expect((await uptime().post(INPUT)).error).toMatchObject({
    status: 409,
    value: { detail: expect.stringContaining(`already checks ${MAX_UPTIME_CHECKS} addresses`) },
  })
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

import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, test } from 'bun:test'
import { UsageWebhookSchema } from '@vittas/contracts'
import { createProject, schema } from '@vittas/postgres'
import { createTestDatabases, createTestOrganization, createTestProject, storeUsage } from '@vittas/testing'
import { eq } from 'drizzle-orm'
import type { z } from 'zod'
import type { JobContext } from '../job'
import { testContext } from '../test-context'
import { deliverNotifications } from './deliver-notifications'
import { watchUsageLimits } from './watch-usage-limits'

const { delivery, destination, project, usageLimit, usageLimitDestination } = schema

const GB = 1_000_000_000

let db: Awaited<ReturnType<typeof createTestDatabases>>
let context: JobContext
let shop: { id: string; organizationId: string }
let received: { id: string; body: z.infer<typeof UsageWebhookSchema> }[]
let status: number
/** The webhook that the organization sends to */
let room: string

const receiver = Bun.serve({
  port: 0,
  async fetch(request) {
    const body = UsageWebhookSchema.strict().parse(await request.json())
    received.push({ id: request.headers.get('webhook-id')!, body })
    return new Response(null, { status })
  },
})

beforeAll(async () => {
  db = await createTestDatabases()
  context = testContext(db, { publicUrl: 'https://vittas.example.com' })
})
beforeEach(async () => {
  shop = (await createTestProject(db.postgres, 'Shop')).project
  const [webhook] = await db.postgres
    .insert(destination)
    .values({ organizationId: shop.organizationId, kind: 'webhook', name: '#ops', target: receiver.url.href })
    .returning()
  room = webhook!.id
  received = []
  status = 200
})
afterEach(async () => {
  setSystemTime()
  await db.postgres.delete(usageLimit)
  await db.postgres.delete(project)
  await db.postgres.delete(destination).where(eq(destination.id, room))
})
afterAll(async () => {
  await receiver.stop(true)
  await db.drop()
})

/** `told` is whether the limit has somewhere to send to */
async function setLimit({ limitBytes = 10 * GB, told = true } = {}) {
  const { organizationId } = shop
  const values = { limitBytes, percents: [50, 80, 100] as (50 | 80 | 100)[] }
  await db.postgres
    .insert(usageLimit)
    .values({ organizationId, ...values })
    .onConflictDoUpdate({ target: usageLimit.organizationId, set: values })
  if (told)
    await db.postgres
      .insert(usageLimitDestination)
      .values({ organizationId, destinationId: room })
      .onConflictDoNothing()
}
const store = (day: string, gigabytes: number, projectId = shop.id) =>
  storeUsage(db.clickhouse, projectId, [{ day, bytes: gigabytes * GB }])
async function round(at: string) {
  setSystemTime(new Date(`${at}Z`))
  await watchUsageLimits.run(context)
  await deliverNotifications.run(context)
}
const told = () => received.map(({ body }) => [body.month, body.percent])

test('each share of the limit is told once a month, over all projects together', async () => {
  const { project: blog } = await createTestProject(db.postgres, 'Blog')
  await setLimit()
  await store('2026-11-02', 3)
  await store('2026-11-02', 1.9, blog.id)
  await round('2026-11-03T00:00')
  expect(told()).toEqual([])

  await store('2026-11-03', 0.2)
  await round('2026-11-03T12:00')
  await round('2026-11-03T12:01')
  expect(told()).toEqual([['2026-11', 50]])
  expect(received[0]!.body.text.split('\n')).toEqual([
    '50% of the monthly limit is used',
    'Test, November 2026',
    '5.1 GB of 10 GB stored.',
    'Vittas keeps receiving data, also above the limit.',
    `https://vittas.example.com/organization/usage?organization=${shop.organizationId}&month=2026-11`,
  ])

  await store('2026-11-20', 20)
  await round('2026-11-21T00:00')
  await round('2026-11-21T00:01')
  // 80 was passed on the way to 100, so one message is enough
  expect(told()).toEqual([
    ['2026-11', 50],
    ['2026-11', 100],
  ])

  await store('2026-12-05', 6)
  await round('2026-12-06T00:00')
  expect(told().at(-1)).toEqual(['2026-12', 50])
})

test('a changed limit starts over, and without a destination nothing is sent', async () => {
  await store('2026-11-02', 9)
  await setLimit({ told: false })
  await round('2026-11-03T00:00')
  expect(told()).toEqual([])
  await setLimit()
  await round('2026-11-03T00:01')
  await setLimit({ limitBytes: 5 * GB })
  await round('2026-11-03T00:02')
  expect(received.map(({ body }) => [body.limitBytes / GB, body.percent])).toEqual([
    [10, 80],
    [5, 100],
  ])
})

test('when the receiver is down the same message is sent again later, and the reason is kept', async () => {
  await setLimit()
  await store('2026-11-02', 6)
  status = 503
  await round('2026-11-03T00:00:00')
  await round('2026-11-03T00:00:05')
  expect(received).toHaveLength(1)
  expect(await db.postgres.select().from(delivery)).toMatchObject([
    { status: 'pending', attempts: 1, lastError: 'The destination answered HTTP 503' },
  ])
  status = 200
  // More was stored meanwhile, but the same id has to mean the same message
  await store('2026-11-03', 1)
  await round('2026-11-03T00:01:00')
  await round('2026-11-03T01:00:00')
  expect(received).toHaveLength(2)
  expect(received[1]).toEqual(received[0]!)
  expect(await db.postgres.select().from(delivery)).toMatchObject([{ status: 'sent', attempts: 2 }])
})

test('a higher share waits for the message of a lower one, so the last message is the true one', async () => {
  await setLimit()
  await store('2026-11-02', 6)
  status = 503
  await round('2026-11-03T00:00:00')
  status = 200
  await store('2026-11-03', 3)
  await round('2026-11-03T00:00:05')
  await round('2026-11-03T00:00:10')
  expect(told()).toEqual([
    ['2026-11', 50],
    ['2026-11', 50],
    ['2026-11', 80],
  ])
})

test('removing the limit also removes a message that still waits', async () => {
  await setLimit()
  await store('2026-11-02', 6)
  setSystemTime(new Date('2026-11-03T00:00Z'))
  await watchUsageLimits.run(context)
  await db.postgres.delete(usageLimit).where(eq(usageLimit.organizationId, shop.organizationId))
  await deliverNotifications.run(context)
  expect(received).toEqual([])
})

test('a problem with one organization does not keep the others from hearing about their limit', async () => {
  await setLimit()
  await store('2026-11-02', 6)
  const { id: organizationId } = await createTestOrganization(db.postgres, 'Second')
  shop = (await createProject(db.postgres, { organizationId, name: 'Shop 2' })).project
  await setLimit()
  await store('2026-11-02', 6)

  let broken = true
  const clickhouse = {
    ...db.clickhouse,
    get query() {
      if (!broken) return db.clickhouse.query
      broken = false
      throw new Error('Too many queries')
    },
  }
  const errors: string[] = []
  const log = { ...context.log, error: (message: string) => void errors.push(message) }
  setSystemTime(new Date('2026-11-03T00:00Z'))
  await watchUsageLimits.run({ ...context, clickhouse, log })
  await deliverNotifications.run(context)
  expect(received).toHaveLength(1)
  expect(errors).toHaveLength(1)
})

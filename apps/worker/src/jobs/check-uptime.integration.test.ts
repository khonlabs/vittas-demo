import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from 'bun:test'
import net from 'node:net'
import type { UsageNotice } from '@vittas/contracts'
import { createProject, schema } from '@vittas/postgres'
import { createTestDatabases, createTestOrganization, createTestProject } from '@vittas/testing'
import { eq } from 'drizzle-orm'
import { testContext } from '../test-context'
import { checkUptime } from './check-uptime'
import { evaluateAlerts } from './evaluate-alerts'

const {
  alertRule,
  alertRuleDestination,
  delivery,
  destination,
  uptimeCheck,
  uptimeResult,
  usageLimit,
  usageNotice,
} = schema

const SECOND = 1000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE

let db: Awaited<ReturnType<typeof createTestDatabases>>
let projectId: string
let organizationId: string
/** What the server answers from now on. The last one stays. */
let answers: number[]

const server = Bun.serve({
  port: 0,
  fetch(request) {
    if (new URL(request.url).pathname === '/moved') return Response.redirect('/health')
    const status = answers.length > 1 ? answers.shift()! : answers[0]!
    return new Response('Hello', { status })
  },
})
const HEALTH = `${server.url}health`

const unreachable = () => Object.assign(new Error('Network is unreachable'), { code: 'ENETUNREACH' })
/** Takes the network away from Vittas during `work`. No request gets an answer, and only these machines take a connection. */
async function withoutNetwork(work: () => Promise<unknown>, { reachable = [] as string[] } = {}) {
  const fetching = spyOn(globalThis, 'fetch').mockImplementation((async () => {
    throw unreachable()
  }) as unknown as typeof fetch)
  const connecting = spyOn(net, 'connect').mockImplementation((({ host }: net.TcpNetConnectOpts) => {
    const socket = new net.Socket()
    queueMicrotask(() => (reachable.includes(host!) ? socket.emit('connect') : socket.destroy(unreachable())))
    return socket
  }) as never)
  await work().finally(() => {
    fetching.mockRestore()
    connecting.mockRestore()
  })
}

beforeAll(async () => {
  db = await createTestDatabases()
  ;({ id: projectId, organizationId } = (await createTestProject(db.postgres)).project)
})
beforeEach(() => {
  answers = [200]
})
afterEach(async () => {
  setSystemTime()
  await db.postgres.delete(uptimeCheck)
  await db.postgres.delete(alertRule)
  await db.postgres.delete(destination).where(eq(destination.kind, 'webhook'))
})
afterAll(async () => {
  await server.stop(true)
  await db.drop()
})

/** A check that was due a second ago */
async function add(url: string, patch: Partial<typeof uptimeCheck.$inferInsert> = {}) {
  const [check] = await db.postgres
    .insert(uptimeCheck)
    .values({ projectId, url, intervalMinutes: 1, nextCheckAt: new Date(Date.now() - 1000), ...patch })
    .returning()
  return check!
}

const round = () => checkUptime.run(testContext(db))
const roundLater = async () => {
  await db.postgres.update(uptimeCheck).set({ nextCheckAt: new Date(Date.now() - 1000) })
  await round()
}

const saved = async (id: string) =>
  (await db.postgres.query.uptimeCheck.findFirst({
    where: { id },
    with: { results: { orderBy: { checkedAt: 'desc' } } },
  }))!

test('an address that answers is up, also after a redirect, and the next check comes after its interval', async () => {
  const [direct, moved] = [await add(HEALTH, { intervalMinutes: 5 }), await add(`${server.url}moved`)]
  await round()

  const check = await saved(direct.id)
  expect(check).toMatchObject({ downSince: null, results: [{ up: true, statusCode: 200, error: null }] })
  expect(check.results[0]!.durationMs).toBeGreaterThan(0)
  expect(check.nextCheckAt.getTime()).toBe(direct.nextCheckAt.getTime() + 5 * MINUTE)
  expect((await saved(moved.id)).results).toMatchObject([{ up: true, statusCode: 200 }])

  // Not due yet
  await round()
  expect((await saved(direct.id)).results).toHaveLength(1)
})

test('an app that restarts was never down, because only the second failed check in a row says so', async () => {
  answers = [503, 200]
  const { id } = await add(HEALTH)
  await round()
  const failed = await saved(id)
  expect(failed).toMatchObject({ downSince: null, results: [{ up: false, statusCode: 503 }] })
  // Much sooner than after its interval
  expect(failed.nextCheckAt.getTime()).toBe(failed.results[0]!.checkedAt.getTime() + 30 * SECOND)
  await roundLater()
  expect(await saved(id)).toMatchObject({ downSince: null, results: [{ up: true }, { up: false }] })
})

test('an outage starts at the first of two failed checks, and then the address is checked as often as before', async () => {
  answers = [503]
  const { id } = await add(HEALTH, { intervalMinutes: 5 })
  await round()
  await roundLater()
  const { downSince, nextCheckAt, results } = await saved(id)
  expect(results).toMatchObject([{ up: false }, { up: false }])
  expect(downSince).toEqual(results[1]!.checkedAt)
  expect(nextCheckAt.getTime()).toBeGreaterThan(Date.now() + 4 * MINUTE)
})

test('an outage keeps the time of its first failed check, and ends when the address answers again', async () => {
  const downSince = new Date(Date.now() - 10 * MINUTE)
  const { id } = await add(HEALTH, { downSince })
  answers = [503]
  await round()
  const down = await saved(id)
  expect(down.results).toMatchObject([{ up: false, statusCode: 503 }])
  expect(down.downSince).toEqual(downSince)

  answers = [200]
  await roundLater()
  expect((await saved(id)).downSince).toBeNull()
})

test('an address without an answer says why, and does not stop the other checks', async () => {
  const [refused, unknown, fine] = [
    await add('http://localhost:1/'),
    await add('http://shop.invalid/'),
    await add(HEALTH),
  ]
  await round()
  expect((await saved(refused.id)).results).toMatchObject([
    { up: false, statusCode: null, durationMs: null, error: 'The server refused the connection' },
  ])
  expect((await saved(unknown.id)).results).toMatchObject([
    { up: false, error: "The domain name doesn't lead to a server" },
  ])
  expect((await saved(fine.id)).results).toMatchObject([{ up: true }])
})

test('an address next to Vittas is only called for an organization of the operator', async () => {
  const { id } = await add(HEALTH)
  await db.postgres.update(schema.user).set({ isOperator: false })
  await round()
  await db.postgres.update(schema.user).set({ isOperator: true })
  expect((await saved(id)).results).toMatchObject([
    { up: false, statusCode: null, error: 'The address is inside the private network of Vittas' },
  ])
})

const createWebhook = async (target: string) =>
  (
    await db.postgres
      .insert(destination)
      .values({ organizationId, kind: 'webhook', name: '#backend', target })
      .returning()
  )[0]!

const answeredLately = (checkId: string) =>
  db.postgres
    .insert(uptimeResult)
    .values({ checkId, checkedAt: new Date(Date.now() - MINUTE), up: true, statusCode: 200 })

test('an address that gives no answer counts while another server in the same network can be reached', async () => {
  const silent = await add('http://10.0.0.1/')
  await createWebhook('http://10.0.0.2/')
  const other = await add('http://10.0.0.3/', { nextCheckAt: new Date(Date.now() + MINUTE) })
  await answeredLately(other.id)
  // Neither says anything about the network that the address is in
  await createWebhook('http://93.184.216.34/')
  await createWebhook('http://127.0.0.1/')
  await withoutNetwork(round, { reachable: ['93.184.216.34', '127.0.0.1'] })
  const before = await saved(silent.id)
  // Vittas may be the one without a network, so nobody can tell
  expect(before).toMatchObject({ downSince: null, results: [] })
  expect(before.nextCheckAt.getTime()).toBeGreaterThan(Date.now() + 20 * SECOND)

  await db.postgres.update(uptimeCheck).set({ nextCheckAt: new Date() }).where(eq(uptimeCheck.id, silent.id))
  await withoutNetwork(round, { reachable: ['10.0.0.3'] })
  expect((await saved(silent.id)).results).toMatchObject([{ up: false, error: 'The connection failed' }])
})

test('a webhook that is gone for good does not make Vittas look offline', async () => {
  const { id: destinationId } = await createWebhook('http://10.0.0.2/')
  const silent = await add('http://10.0.0.1/')
  const reached = { month: '2026-12', percent: 80 as const, limitBytes: 1_000_000 }
  await db.postgres.insert(usageLimit).values({ organizationId, limitBytes: 1_000_000, percents: [80] })
  const [notice] = await db.postgres
    .insert(usageNotice)
    .values({ organizationId, ...reached, notice: {} as UsageNotice })
    .returning()
  await db.postgres
    .insert(delivery)
    .values({ usageNoticeId: notice!.id, destinationId, status: 'failed', attempts: 30 })
  await withoutNetwork(round)
  expect((await saved(silent.id)).results).toMatchObject([{ up: false }])
})

test('a server that takes all of its addresses down counts, because they say nothing about Vittas', async () => {
  const checks = await Promise.all(['/', '/shop', ':8080/api'].map((rest) => add(`http://10.0.0.1${rest}`)))
  for (const { id } of checks) await answeredLately(id)
  await withoutNetwork(round)
  for (const { id } of checks) expect((await saved(id)).results).toMatchObject([{ up: false }, { up: true }])
})

test('a Vittas without a network wakes up nobody, and an address that is really down still does', async () => {
  const startedAt = Date.now()
  const at = (seconds: number) => setSystemTime(startedAt + seconds * SECOND)
  const { id: destinationId } = await createWebhook('http://10.0.0.2/')
  const [rule] = await db.postgres
    .insert(alertRule)
    .values({
      organizationId,
      name: 'App is down',
      metric: 'down',
      environment: null,
      threshold: 1,
      windowMinutes: 15,
      watchingSince: new Date(startedAt - MINUTE),
    })
    .returning()
  await db.postgres.insert(alertRuleDestination).values({ ruleId: rule!.id, destinationId })
  const healthy = await Promise.all(['a', 'b', 'c'].map((path) => add(`${server.url}${path}`)))
  const context = testContext(db)
  const told = async () =>
    (await db.postgres.query.alertNotice.findMany()).map(({ notice }) => notice.address!.url)
  async function runUntil(from: number, to: number) {
    for (let seconds = from; seconds <= to; seconds += 15) {
      at(seconds)
      await checkUptime.run(context)
      await evaluateAlerts.run(context)
    }
  }

  await runUntil(0, 60)
  await withoutNetwork(() => runUntil(75, 240))
  await runUntil(255, 375)
  expect(await told()).toEqual([])
  for (const { id } of healthy) expect((await saved(id)).results.every(({ up }) => up)).toBe(true)

  const gone = await add('http://localhost:1/', { nextCheckAt: new Date() })
  await runUntil(390, 405)
  expect(await told()).toEqual([])
  await runUntil(420, 435)
  expect(await told()).toEqual([gone.url])
}, 20_000)

test('results are deleted after a week', async () => {
  const { id } = await add(HEALTH)
  const daysAgo = (days: number) => new Date(Date.now() - days * DAY)
  await db.postgres.insert(uptimeResult).values([
    { checkId: id, checkedAt: daysAgo(8), up: true },
    { checkId: id, checkedAt: daysAgo(6), up: true },
  ])
  await round()
  const { results } = await saved(id)
  expect(results).toHaveLength(2)
  expect(results[1]!.checkedAt.getTime()).toBeGreaterThan(daysAgo(7).getTime())
})

test('addresses that hang do not hold up the checks of another organization', async () => {
  const hanging = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) })
  await db.postgres.insert(uptimeCheck).values(
    Array.from({ length: 250 }, (_, n) => ({
      projectId,
      url: `${hanging.url}${n}`,
      intervalMinutes: 1 as const,
      nextCheckAt: new Date(0),
    })),
  )
  const other = await createTestOrganization(db.postgres, 'Other')
  const { project } = await createProject(db.postgres, { organizationId: other.id, name: 'Blog' })
  const { id } = await add(HEALTH, { projectId: project.id })

  const stopping = new AbortController()
  const running = checkUptime.run(testContext(db, { signal: stopping.signal }))
  while ((await saved(id)).results.length === 0) await Bun.sleep(20)
  stopping.abort()
  await expect(running).rejects.toThrow()
  expect((await saved(id)).results).toMatchObject([{ up: true }])
  await hanging.stop(true)
})

test('a check that is waiting when the worker stops saves nothing, so the next worker does it again', async () => {
  const asked = Promise.withResolvers<void>()
  const hanging = Bun.serve({
    port: 0,
    fetch() {
      asked.resolve()
      return new Promise<Response>(() => {})
    },
  })
  const { id } = await add(hanging.url.href)
  const stopping = new AbortController()
  const running = checkUptime.run(testContext(db, { signal: stopping.signal }))
  await asked.promise
  stopping.abort()
  await expect(running).rejects.toThrow()
  expect((await saved(id)).results).toEqual([])
  await hanging.stop(true)
})

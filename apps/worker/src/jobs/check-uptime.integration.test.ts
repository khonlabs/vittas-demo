import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { createProject, schema } from '@vittas/postgres'
import { createTestDatabases, createTestOrganization, createTestProject } from '@vittas/testing'
import { testContext } from '../test-context'
import { checkUptime } from './check-uptime'

const { uptimeCheck, uptimeResult } = schema

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

let db: Awaited<ReturnType<typeof createTestDatabases>>
let projectId: string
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

beforeAll(async () => {
  db = await createTestDatabases()
  projectId = (await createTestProject(db.postgres)).project.id
})
beforeEach(() => {
  answers = [200]
})
afterEach(() => db.postgres.delete(uptimeCheck))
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

test('one failure is tried again before the address counts as down', async () => {
  answers = [503, 200]
  const { id } = await add(HEALTH)
  await round()
  expect(await saved(id)).toMatchObject({ downSince: null, results: [{ up: true }] })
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
  const { downSince, results } = await saved(refused.id)
  expect(results).toMatchObject([
    { up: false, statusCode: null, durationMs: null, error: 'The server refused the connection' },
  ])
  expect(downSince).toEqual(results[0]!.checkedAt)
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
  const { id } = await add(HEALTH)
  const stopping = new AbortController()
  answers = [503]
  const running = checkUptime.run(testContext(db, { signal: stopping.signal }))
  await Bun.sleep(300)
  stopping.abort()
  await expect(running).rejects.toThrow()
  expect((await saved(id)).results).toEqual([])
})

import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import { type JobName, JobNameSchema, type LevelCondition } from '@vittas/contracts'
import { saveSuccess, schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  requestSpan,
  storeErrorIssue,
  storeTraces,
} from '@vittas/testing'
import type { App } from './app'
import { createTestApp, signUp } from './test-app'

/* How a project is doing right now, which the overview, the page of all projects and assistants say with the same words */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let cookie = ''
let organization: string

beforeAll(async () => {
  db = await createTestDatabases()
  app = createTestApp(db)
  cookie = await signUp(app)
})
beforeEach(() => workerRanAt(Date.now()))
afterAll(() => db.drop())

/** When all jobs of Vittas last ended well */
const workerRanAt = (at: number) =>
  Promise.all(
    JobNameSchema.options.map((job) =>
      saveSuccess(db.postgres, { job, succeededAt: new Date(at), lateAt: new Date(at + 3 * MINUTE) }),
    ),
  )

const api = (of = app) => treaty(of, { headers: { cookie }, parseDate: false }).api

type Traffic = { count: number; from: number; to: number; failed?: boolean; isJob?: boolean }

async function createShop(name: string) {
  const { project } = await createTestProject(db.postgres, name)
  organization = project.organizationId
  return {
    id: project.id,
    /** So many requests, evenly between two moments */
    send: (...traffic: Traffic[]) =>
      storeTraces(
        db.clickhouse,
        project.id,
        traffic.flatMap(({ count, from, to, failed = false, isJob }) =>
          Array.from({ length: count }, (_, i) => [
            requestSpan({
              startMs: from + ((to - from) * i) / count,
              failed,
              ...(isJob && { attributes: { 'http.request.method': 'JOB' } }),
            }),
          ]),
        ),
      ),
    now: async (query: { service?: string; environment?: string } = {}, of = app) =>
      (await api(of).projects({ project: project.slug }).situation.get({ query })).data!,
  }
}

const healthy = { count: 60, from: NOW - HOUR, to: NOW }

test('requests that all fail without any error are said before an old issue, until they work again', async () => {
  const shop = await createShop('Failing')
  await shop.send(healthy)
  expect(await shop.now()).toEqual({ kind: 'fine', silence: null })

  await storeErrorIssue(db.postgres, { projectId: shop.id, fingerprint: 'old', service: 'shop' })
  expect(await shop.now()).toEqual({ kind: 'issues', count: 1, broken: 1 })

  await shop.send({ count: 300, from: NOW - 3 * MINUTE, to: NOW, failed: true })
  expect(await shop.now()).toMatchObject({ kind: 'failing', share: 'most', work: 'requests' })
  expect((await shop.now({ service: 'other' })).kind).toBe('quiet')

  const { data: summaries } = await api()
    .organizations({ organization })
    .summaries.get({ query: { range: '6h' } })
  expect(summaries!.find(({ slug }) => slug === 'failing')!.situation).toMatchObject({ kind: 'failing' })
})

test('an app that is silent when it is usually busy is missed, and one that always rests now is not', async () => {
  const [busy, resting] = [await createShop('Silent'), await createShop('Resting')]
  const lastAt = NOW - 2 * HOUR
  const midnight = NOW - 13 * HOUR
  const days = Array.from({ length: 29 }, (_, daysAgo) => daysAgo * DAY)
  const mornings = days.map((ago) => ({ count: 20, from: midnight - ago, to: lastAt - ago }))
  await resting.send(...mornings)
  // Every day but today it went on
  const afternoons = days.slice(1).map((ago) => ({ count: 30, from: lastAt - ago, to: NOW - ago }))
  await busy.send(...mornings, ...afternoons)
  expect(await busy.now()).toMatchObject({ kind: 'silent', work: 'requests', usual: 30 })
  expect(await resting.now()).toMatchObject({ kind: 'fine', silence: { work: 'requests' } })
})

test('a project that is too new to know what is normal says since when nothing came in', async () => {
  const shop = await createShop('New')
  expect(await shop.now()).toEqual({ kind: 'quiet', silence: null })
  await shop.send({ count: 500, from: NOW - 2 * DAY, to: NOW - HOUR })
  expect(await shop.now()).toMatchObject({ kind: 'quiet', silence: { work: 'requests' } })
})

test('a project with only background jobs is judged by them', async () => {
  const shop = await createShop('Jobs')
  await shop.send({ ...healthy, isJob: true })
  expect((await shop.now()).kind).toBe('fine')
  await shop.send({ count: 100, from: NOW - 2 * MINUTE, to: NOW, isJob: true, failed: true })
  expect(await shop.now()).toMatchObject({ kind: 'failing', work: 'jobs' })
})

test('nothing is called fine while Vittas itself does not look', async () => {
  const shop = await createShop('Unchecked')
  await shop.send(healthy)
  const stoppedAt = Date.now() - 30 * MINUTE
  await workerRanAt(stoppedAt)
  // A web app that starts now remembers nothing of the test before
  const later = createTestApp(db)
  expect(await shop.now({}, later)).toEqual({ kind: 'unchecked', why: 'stopped', since: stoppedAt })
  await shop.send({ count: 300, from: NOW - MINUTE, to: NOW, failed: true })
  expect((await shop.now({}, later)).kind).toBe('failing')
})

test('an app that is silent while Vittas itself stopped is not blamed for it, and one job that is late changes nothing about that', async () => {
  const shop = await createShop('Blameless')
  const lastAt = NOW - 30 * MINUTE
  const days = Array.from({ length: 30 }, (_, daysAgo) => daysAgo * DAY)
  await shop.send(
    ...days.map((ago) => ({ count: 40, from: lastAt - HOUR - ago, to: (ago ? NOW : lastAt) - ago })),
  )
  const isLate = (job: JobName) =>
    saveSuccess(db.postgres, { job, succeededAt: new Date(lastAt), lateAt: new Date(lastAt + MINUTE) })
  await isLate('detect-issues')
  expect(await shop.now({}, createTestApp(db))).toMatchObject({ kind: 'silent' })
  await workerRanAt(lastAt)
  expect(await shop.now({}, createTestApp(db))).toEqual({ kind: 'unchecked', why: 'stopped', since: lastAt })
})

test('an address that is down comes first, and one that was not checked lately is not called down', async () => {
  const shop = await createShop('Down')
  await shop.send({ count: 300, from: NOW - 3 * MINUTE, to: NOW, failed: true })
  const downSince = new Date(NOW - 10 * MINUTE)
  const [check] = await db.postgres
    .insert(schema.uptimeCheck)
    .values({ projectId: shop.id, url: 'https://shop.example.com/', intervalMinutes: 1, downSince })
    .returning({ id: schema.uptimeCheck.id })
  const failedAt = (minutesAgo: number) =>
    db.postgres.insert(schema.uptimeResult).values({
      checkId: check!.id,
      checkedAt: new Date(NOW - minutesAgo * MINUTE),
      up: false,
      error: 'No answer',
    })
  await failedAt(9)
  expect((await shop.now()).kind).toBe('failing')
  await failedAt(0)
  expect(await shop.now()).toEqual({
    kind: 'down',
    addresses: [{ url: 'https://shop.example.com/', since: downSince.getTime() }],
  })
})

test('while Vittas has no network, a project with an address to check is not called fine', async () => {
  const shop = await createShop('Offline')
  await shop.send(healthy)
  const addAddress = (url: string) =>
    db.postgres
      .insert(schema.uptimeCheck)
      .values({ projectId: shop.id, url, intervalMinutes: 1 })
      .returning({ id: schema.uptimeCheck.id })
  const [check] = await addAddress('https://shop.example.com/')
  // One that was just added is checked any moment
  await addAddress('https://blog.example.com/')
  const answeredAt = async (minutesAgo: number) => {
    const checkedAt = new Date(NOW - minutesAgo * MINUTE)
    await db.postgres
      .insert(schema.uptimeResult)
      .values({ checkId: check!.id, checkedAt, up: true, statusCode: 200 })
    return checkedAt.getTime()
  }
  const since = await answeredAt(20)
  expect(await shop.now()).toEqual({ kind: 'unchecked', why: 'offline', since })
  await answeredAt(0)
  expect((await shop.now()).kind).toBe('fine')
})

test('an alert about one environment is no news about another one', async () => {
  const shop = await createShop('Two environments')
  await shop.send(healthy)
  const fire = async (condition: LevelCondition) => {
    const [rule] = await db.postgres
      .insert(schema.alertRule)
      .values({ organizationId: organization, projectId: shop.id, name: 'Slow', condition })
      .returning({ id: schema.alertRule.id })
    await db.postgres
      .insert(schema.alertIncident)
      .values({ ruleId: rule!.id, projectId: shop.id, startedAt: new Date(NOW), peakValue: 900 })
  }
  const slow = { metric: 'p95', routeId: null, threshold: 300, windowMinutes: 15 } as const
  await fire({ ...slow, environment: 'staging' })
  expect((await shop.now({ environment: 'production' })).kind).toBe('fine')
  expect(await shop.now()).toEqual({ kind: 'alerts', count: 1 })

  await fire({ ...slow, environment: null })
  expect(await shop.now({ environment: 'production' })).toEqual({ kind: 'alerts', count: 1 })
})

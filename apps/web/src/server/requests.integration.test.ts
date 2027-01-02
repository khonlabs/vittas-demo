import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import type { Range } from '@vittas/contracts'
import type { Span } from '@vittas/core'
import { createTestDatabases, createTestProject, requestSpan, storeTraces } from '@vittas/testing'
import type { App } from './app'
import { createTestApp, signUp } from './test-app'

const NOW = Date.now()
const range: Range = '1h'

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let cookie = ''
let project: { id: string; slug: string }

const api = () => treaty(app, { headers: { cookie }, parseDate: false }).api
const shop = () => api().projects({ project: project.slug })

/** One request every second, the latest a minute ago */
const traffic = (count: number, span: Partial<Span> = {}) =>
  storeTraces(
    db.clickhouse,
    project.id,
    Array.from({ length: count }, (_, i) => [requestSpan({ startMs: NOW - 60_000 - i * 1_000, ...span })]),
  )
const JOB = { name: 'mails', layer: 'job', kind: 'consumer', durationMs: 5_000 } as const
const HEALTH_CHECK = { attributes: { 'http.route': '/health' } }
const MINUTE = 60_000
/** Answered after 40 ms and then open for 5 to 6 minutes */
const STREAM = {
  durationMs: 5 * MINUTE,
  attributes: {
    'http.route': '/events',
    'http.response.header.content-type': 'text/event-stream',
    'fw.answered_ms': '40',
  },
}
const CALLER_LEFT = { attributes: { 'http.response.status_code': '' } }

beforeAll(async () => {
  db = await createTestDatabases()
  app = createTestApp(db)
  cookie = await signUp(app)
})
beforeEach(async () => {
  project = (await createTestProject(db.postgres, 'Shop')).project
})
afterAll(() => db.drop())

/** How many requests each part of the pages counts for one service */
async function countsOf(service: string) {
  const query = { range, service }
  const [overview, timeline, list, breakdown] = await Promise.all([
    shop().overview.get({ query }),
    shop().timeline.get({ query }),
    shop().requests.get({ query }),
    shop().breakdown.get({ query: { range, by: 'service' } }),
  ])
  return {
    total: overview.data!.stats.count,
    card: overview.data!.services.map(({ count }) => count),
    chart: timeline.data!.buckets.reduce((sum, { count }) => sum + count, 0),
    list: list.data!.total,
    breakdown: breakdown.data!.groups.find(({ name }) => name === service)?.count,
  }
}

test('a worker shows its jobs, also when something checks its health over HTTP', async () => {
  await traffic(10, { ...JOB, service: 'worker' })
  await traffic(5, { ...HEALTH_CHECK, service: 'worker' })
  expect(await countsOf('worker')).toEqual({ total: 10, card: [10], chart: 10, list: 10, breakdown: 10 })
  const { data: projects } = await api().projects.get()
  expect(projects!.find(({ id }) => id === project.id)!.services).toMatchObject([
    { id: 'worker', kind: 'worker' },
  ])
})

test('a service that also runs jobs counts only its requests, and every part of the pages agrees', async () => {
  await traffic(10, { service: 'api' })
  await traffic(5, { ...JOB, service: 'api' })
  expect(await countsOf('api')).toEqual({ total: 10, card: [10], chart: 10, list: 10, breakdown: 10 })
})

test('comparing versions leaves out the jobs of a worker, as the numbers of the whole system do', async () => {
  await traffic(10, { serviceVersion: 'v1', durationMs: 100 })
  await traffic(10, { serviceVersion: 'v2', durationMs: 250 })
  await traffic(2, { ...JOB, service: 'worker', serviceVersion: 'v1' })
  const { data } = await shop().breakdown.get({ query: { range, by: 'version' } })
  expect(data!.groups.map(({ name, count, p95 }) => [name, count, p95])).toEqual([
    ['v1', 10, 100],
    ['v2', 10, 250],
  ])
})

test('going through the pages of the slowest requests shows each one once, also when they took equally long', async () => {
  for (let batch = 0; batch < 6; batch++) await traffic(50)
  const pages = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      shop().requests.get({ query: { range, sort: 'duration', page: i + 1 } }),
    ),
  )
  expect(new Set(pages.flatMap(({ data }) => data!.items.map(({ id }) => id))).size).toBe(300)
})

test('a trace ID finds its request or job, and a short word is never taken for the start of one', async () => {
  const [first] = await traffic(300)
  const [job] = await traffic(1, JOB)
  await traffic(3, { attributes: { 'http.route': '/ads' } })
  const found = async (q: string) => (await shop().requests.get({ query: { range, q } })).data!.total
  expect(await found(job!.traceId)).toBe(1)
  expect(await found(first!.traceId.slice(0, 12))).toBe(1)
  expect(await found('ad')).toBe(3)
})

test('a request whose caller left before the answer counts, but not as one that went well', async () => {
  await traffic(3)
  await traffic(2, CALLER_LEFT)
  await traffic(1, JOB)
  const totalOf = async (filter: { status?: 'ok'; method?: string }) =>
    (await shop().requests.get({ query: { range, ...filter } })).data!.total
  expect(await totalOf({})).toBe(5)
  expect(await totalOf({ status: 'ok' })).toBe(3)
  expect(await totalOf({ status: 'ok', method: 'JOB' })).toBe(1)
})

test('a connection that stays open for minutes is as fast as its answer, and the pages say how long it was open', async () => {
  await traffic(10, { durationMs: 80 })
  await traffic(9, STREAM)
  const [longest] = await traffic(1, { ...STREAM, durationMs: 6 * MINUTE })
  const query = { range }
  const [overview, slowest, slow, routes, alert] = await Promise.all([
    shop().overview.get({ query }),
    shop().requests.get({ query: { range, sort: 'duration' } }),
    shop().requests.get({ query: { range, min: 1_000 } }),
    shop().routes.get({ query }),
    shop().alerts.preview.post({
      metric: 'p95',
      environment: null,
      routeId: null,
      threshold: 300,
      windowMinutes: 15,
    }),
  ])
  expect(overview.data!.stats.p95).toBeLessThan(100)
  expect(slowest.data!.items[0]).toMatchObject({ path: '/orders', duration: 80, openFor: null })
  expect(slow.data!.total).toBe(0)
  expect(alert.data).toMatchObject({ current: { verdict: 'below' }, incidents: [] })
  const streamsOf = (path: string) => routes.data!.find((route) => route.path === path)!.streams
  expect(streamsOf('/orders')).toBeNull()
  expect(streamsOf('/events')).toEqual({ count: 10, p50: 5 * MINUTE - 40, longest: 6 * MINUTE - 40 })

  const { data } = await shop().traces({ trace: longest!.traceId }).get()
  expect(data!.trace).toMatchObject({ duration: 40, openFor: 6 * MINUTE - 40, layers: { request: 40 } })
  // The timeline still has all of it
  expect(data!.spans).toMatchObject([{ duration: 6 * MINUTE }])
})

test('without requests nobody knows how fast they are or how often they fail, so no page says 0', async () => {
  const none = { count: 0, p50: null, p95: null, p99: null, errorRate: null }
  const { organizationId } = (await db.postgres.query.project.findFirst({ where: { id: project.id } }))!
  const [overview, traffic, summaries] = await Promise.all([
    shop().overview.get({ query: { range } }),
    shop().traffic.get({ query: { range } }),
    api().organizations({ organization: organizationId }).summaries.get({ query: { range } }),
  ])
  expect(overview.data).toMatchObject({ stats: none, previous: null, services: [] })
  expect(traffic.data!.stats).toEqual(none)
  expect(summaries.data!.find(({ slug }) => slug === project.slug)!.stats).toEqual(none)
})

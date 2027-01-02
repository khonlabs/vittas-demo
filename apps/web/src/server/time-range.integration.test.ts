import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import type { BreakdownMeasure, Dimension, FixedRange, Range } from '@vittas/contracts'
import type { Span } from '@vittas/core'
import { createTestDatabases, createTestProject, requestSpan, storeTraces } from '@vittas/testing'
import type { App } from './app'
import { createTestApp, signUp, withTooMuchToRead } from './test-app'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let cookie = ''
let project: { id: string; slug: string }

const shop = () =>
  treaty(app, { headers: { cookie }, parseDate: false }).api.projects({ project: project.slug })

const minutesAgo = (from: number, to: number): FixedRange => `${NOW - from * MINUTE}-${NOW - to * MINUTE}`

/** `count` requests spread evenly between `from` and `to` minutes ago */
const traffic = (count: number, from: number, to: number, span: Partial<Span> = {}) =>
  storeTraces(
    db.clickhouse,
    project.id,
    Array.from({ length: count }, (_, i) => [
      requestSpan({ ...span, startMs: NOW - (from + ((to - from) * i) / count) * MINUTE }),
    ]),
  )

beforeAll(async () => {
  db = await createTestDatabases()
  app = createTestApp(db)
  cookie = await signUp(app)
})
beforeEach(async () => {
  project = (await createTestProject(db.postgres, 'Shop')).project
})
afterAll(() => db.drop())

test('every page shows only what happened between the start and the end of a fixed range', async () => {
  await traffic(10, 240, 180, { service: 'old' })
  await traffic(3, 240, 180, { attributes: { 'http.route': '/health' } })
  const caller = requestSpan({ service: 'new', startMs: NOW - 30 * MINUTE })
  const called = { traceId: caller.traceId, parentSpanId: caller.spanId, startMs: caller.startMs }
  await storeTraces(db.clickhouse, project.id, [[caller, requestSpan({ ...called, service: 'orders' })]])
  await traffic(4, 60, 0, { attributes: { 'http.route': '/health' } })

  const during = async (range: Range) => {
    const query = { range }
    const [overview, timeline, answers, spent, points, requests, routes, map] = await Promise.all([
      shop().overview.get({ query }),
      shop().timeline.get({ query }),
      shop().traffic.get({ query }),
      shop()['time-spent'].get({ query }),
      shop().points.get({ query }),
      shop().requests.get({ query }),
      shop().routes.get({ query }),
      shop()['service-map'].get({ query }),
    ])
    return {
      overview: overview.data?.stats.count,
      healthChecks: overview.data?.healthChecks.count,
      timeline: timeline.data?.buckets.reduce((sum, { count }) => sum + count, 0),
      answers: answers.data?.buckets.reduce((sum, bucket) => sum + bucket.answers.success, 0),
      spent: spent.data?.buckets.reduce((sum, { count }) => sum + count, 0),
      points: points.data?.id.length,
      requests: requests.data?.total,
      services: [...new Set(routes.data?.routes.map(({ service }) => service))].toSorted(),
      calls: map.data?.calls.length,
    }
  }
  const old = {
    overview: 10,
    timeline: 10,
    answers: 10,
    spent: 10,
    points: 10,
    requests: 10,
    services: ['old'],
    calls: 0,
  }
  expect(await during(minutesAgo(250, 170))).toEqual({ ...old, healthChecks: 3 })
  const recent = {
    overview: 1,
    timeline: 1,
    answers: 1,
    spent: 1,
    points: 1,
    requests: 1,
    services: ['new'],
    calls: 1,
  }
  expect(await during(minutesAgo(65, 0))).toEqual({ ...recent, healthChecks: 4 })
})

test('data transfer adds up the answers that say how big they were, and counts how many do', async () => {
  const sizes = { 'http.request.body.size': '100', 'http.response.body.size': '2000' }
  await traffic(3, 60, 30, { service: 'sized', attributes: sizes })
  await traffic(2, 60, 30, { service: 'sized' })
  await traffic(1, 60, 30, { service: 'silent' })

  const during = async (service: string) => {
    const query = { range: minutesAgo(90, 0), service }
    const [traffic, routes] = await Promise.all([shop().traffic.get({ query }), shop().routes.get({ query })])
    const sum = (key: 'received' | 'sent' | 'measured') =>
      traffic.data?.buckets.reduce((total, { transfer }) => total + transfer[key], 0)
    return {
      received: sum('received'),
      sent: sum('sent'),
      measured: sum('measured'),
      routes: routes.data?.routes.map(({ sentBytes }) => sentBytes),
    }
  }
  expect(await during('sized')).toEqual({ received: 300, sent: 6000, measured: 3, routes: [6000] })
  expect(await during('silent')).toEqual({ received: 0, sent: 0, measured: 0, routes: [null] })
})

test('numbers are only compared with a previous period that has data from its start', async () => {
  const previous = async () => (await shop().overview.get({ query: { range: '1h' } })).data?.previous
  await traffic(10, 90, 0)
  expect(await previous()).toBeNull()
  await traffic(1, 150, 140)
  expect(await previous()).toMatchObject({ errorRate: 0 })
})

test('a number only counts as changed when that is more than chance', async () => {
  const changes = async () => (await shop().overview.get({ query: { range: '1h' } })).data?.previous?.changes
  // The first request of the app is older than both periods, so the one before is complete
  await traffic(1, 150, 140)
  await traffic(400, 120, 60)
  await traffic(3, 120, 60, { failed: true })
  await traffic(430, 60, 0)
  await traffic(5, 60, 0, { failed: true })
  expect(await changes()).toEqual({ count: 'same', errorRate: 'same', p95: 'same' })

  await traffic(200, 60, 0, { failed: true, durationMs: 900 })
  expect(await changes()).toEqual({ count: 'up', errorRate: 'up', p95: 'up' })
})

test('with more failed requests than dots, the dots still cover the whole period', async () => {
  const failed = 45_000
  await traffic(failed, (7 * DAY) / MINUTE, 0, { failed: true })
  const { data } = await shop().points.get({ query: { range: '7d' } })
  expect(data!.total).toBeGreaterThan(failed * 0.95)
  expect(data!.id.length).toBeWithin(10_000, 40_001)
  const perDay = Array.from(
    { length: 7 },
    (_, day) => data!.ts.filter((ts) => Math.floor((NOW - ts) / DAY) === day).length,
  )
  for (const count of perDay) expect(count).toBeGreaterThan(data!.id.length / 10)
}, 20_000)

test('with more requests than dots, the dots of an area still tell how many requests are in it', async () => {
  await traffic(50_000, 50, 30, { durationMs: 20 })
  await traffic(1_000, 50, 30, { durationMs: 900 })
  await traffic(5_000, 30, 10, { durationMs: 20, failed: true })
  const { data } = await shop().points.get({ query: { range: '1h' } })
  const { total, ts, failed, standsFor } = data!
  expect(total).toBe(56_000)
  expect(ts.length).toBeLessThan(30_000)
  const sumOf = (isIn: (i: number) => boolean) =>
    standsFor.reduce((sum, requests, i) => sum + (isIn(i) ? requests : 0), 0)
  const share = (isIn: (i: number) => boolean) => (sumOf(isIn) / sumOf(() => true)) * total
  expect(share((i) => ts[i]! < NOW - 40 * MINUTE)).toBeWithin(24_500, 26_500)
  expect(share((i) => failed[i]!)).toBeWithin(4_700, 5_300)
}, 20_000)

test('a time that makes no sense is refused, and any other works however far away it is', async () => {
  const overviewOf = async (range: Range) => (await shop().overview.get({ query: { range } })).status
  expect(await overviewOf(`${NOW}-${NOW - DAY}`)).toBe(422)
  expect(await overviewOf('9000000000000000-9000000000060000')).toBe(422)
  expect((await shop().requests.get({ query: { from: 1e300 } })).status).toBe(422)
  expect((await shop().logs.get({ query: { to: -1 } })).status).toBe(422)

  const lastMoment = Date.UTC(2299, 0)
  for (const range of [`0-${DAY}`, `${lastMoment - DAY}-${lastMoment}`] as const) {
    const query = { range }
    const answers = await Promise.all([
      shop().overview.get({ query }),
      shop().timeline.get({ query }),
      shop().requests.get({ query }),
      shop().routes.get({ query }),
      shop().logs.get({ query }),
      shop().metrics.get({ query }),
      shop()['service-map'].get({ query }),
    ])
    expect(answers.map(({ status }) => status)).toEqual(Array(7).fill(200))
  }
})

test('a breakdown gives each part of the system the numbers of the requests that the list shows for it', async () => {
  await traffic(8, 60, 30, { service: 'api', serviceVersion: 'v1' })
  await traffic(4, 30, 0, { service: 'api', serviceVersion: 'v2', durationMs: 900, failed: true })
  const caller = requestSpan({ service: 'api', serviceVersion: 'v1', startMs: NOW - 40 * MINUTE })
  const called = { traceId: caller.traceId, parentSpanId: caller.spanId, startMs: caller.startMs }
  const job = requestSpan({ service: 'mails', layer: 'job', kind: 'consumer', startMs: NOW - 5 * MINUTE })
  await storeTraces(db.clickhouse, project.id, [
    [caller, requestSpan({ ...called, service: 'orders' })],
    [job],
  ])

  const range = minutesAgo(70, 0)
  const breakdown = async (query: { by: Dimension; measure?: BreakdownMeasure; method?: string }) =>
    (await shop().breakdown.get({ query: { range, ...query } })).data!
  const countsBy = async (by: Dimension, method?: string) =>
    (await breakdown({ by, method })).groups.map(({ name, count }) => [name, count])

  expect(await countsBy('service')).toEqual([
    ['api', 13],
    ['orders', 1],
  ])
  expect(await countsBy('service', 'JOB')).toEqual([['mails', 1]])
  // Only the calls from outside, so the call from one service to the other is not counted twice
  expect(await countsBy('code')).toEqual([
    ['200', 9],
    ['500', 4],
  ])

  const versions = await breakdown({ by: 'version', measure: 'p95' })
  expect(versions.groups[0]).toMatchObject({ name: 'v2', count: 4, errorRate: 1, p95: 900 })
  const [slowest] = versions.lines
  expect(slowest).toMatchObject({ name: 'v2' })
  expect(new Set(slowest!.values)).toEqual(new Set([null, 900]))

  const page = await shop().requests.get({ query: { range, version: 'v2', code: 500 } })
  expect(page.data?.total).toBe(4)
})

test('a period with more data than ClickHouse can read in time says so once, instead of asking for it again and again', async () => {
  app = createTestApp(db, { clickhouse: await withTooMuchToRead(db) })
  const { status, error } = await shop().overview.get({ query: { range: '30d' } })
  app = createTestApp(db)
  // Pages try again by themselves after a 5xx
  expect(status).toBe(422)
  expect(error!.value).toMatchObject({ detail: expect.stringContaining('Choose a shorter period') })
})

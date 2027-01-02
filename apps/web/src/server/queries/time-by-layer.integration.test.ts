import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Layer, type LayerTimes, RoutesQuerySchema } from '@vittas/contracts'
import { windowOf } from '@vittas/core'
import { createTestDatabases, createTestProject, requestSpan, storeTraces } from '@vittas/testing'
import { overviewOf } from './overview'
import { selectRequests } from './requests'
import { listRoutes } from './routes'
import { timeSpentOf } from './time-by-layer'

const MINUTE = 60_000
const REQUESTS = 2000

let db: Awaited<ReturnType<typeof createTestDatabases>>

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

type Steps = Partial<Record<Layer, number>>

/** A request that does one step after the other, and then works in its handler for 2 ms */
function request(steps: Steps, startMs: number) {
  const waited = Object.values(steps).reduce((sum, ms) => sum + ms, 0)
  const root = requestSpan({ layer: 'handler', startMs, durationMs: waited + 2 })
  let at = startMs
  const children = Object.entries(steps).map(([layer, durationMs]) => {
    const child = requestSpan({
      traceId: root.traceId,
      parentSpanId: root.spanId,
      kind: 'internal',
      layer: layer as Layer,
      name: layer,
      startMs: at,
      durationMs,
    })
    at += durationMs
    return child
  })
  return [root, ...children] satisfies [typeof root, ...typeof children]
}

/** Stores requests from the last hour, and reads what the pages say about them */
async function shopWith(stepsOf: (i: number) => Steps, requests = REQUESTS) {
  const { project } = await createTestProject(db.postgres)
  const now = Date.now()
  await storeTraces(
    db.clickhouse,
    project.id,
    Array.from({ length: requests }, (_, i) =>
      request(stepsOf(i), now - 50 * MINUTE + (i * 40 * MINUTE) / requests),
    ),
  )
  const { services } = await overviewOf(db.clickhouse, project, { range: '1h' })
  const {
    routes: [route],
  } = await listRoutes(db.clickhouse, project, RoutesQuerySchema.parse({ range: '1h' }))
  return { project, service: services[0]!.requests!, route: route! }
}

/** From 3 to 13 ms, in a mixed order */
const query = (i: number) => 3 + ((i * 617) % 1000) / 100
/** One in a thousand requests keeps its connection open until there is news, such as with long polling */
const longPoll = (i: number): Steps => (i % 1000 === 0 ? { provider: 295_000 } : {})
/** 8% of the requests ask another company */
const external = (i: number): Steps => (i % 25 < 2 ? { external: 150 } : {})

const totalOf = (times: LayerTimes) => Object.values(times).reduce((sum, ms) => sum + ms, 0)
const topOf = (times: LayerTimes) => Object.entries(times).toSorted(([, a], [, b]) => b - a)[0]![0]

test('a few requests that wait for minutes change neither the typical nor the slow request', async () => {
  const normal = await shopWith((i) => ({ db: query(i) }))
  const withLongPolls = await shopWith((i) => ({ db: query(i), ...longPoll(i) }))
  for (const { layers, p50, p95 } of [withLongPolls.service, withLongPolls.route]) {
    expect(topOf(layers.p50)).toBe('db')
    expect(topOf(layers.p95!)).toBe('db')
    // Each bar explains the number that stands next to it
    expect(totalOf(layers.p50)).toBeCloseTo(p50)
    expect(totalOf(layers.p95!)).toBeCloseTo(p95)
  }
  expect(withLongPolls.service.layers.p50.db! / normal.service.layers.p50.db!).toBeCloseTo(1, 1)
  expect(withLongPolls.service.layers.p95!.db! / normal.service.layers.p95!.db!).toBeCloseTo(1, 1)
})

test('a database that takes twice as long takes twice as long in both requests', async () => {
  const before = await shopWith((i) => ({ db: query(i), ...longPoll(i) }))
  const after = await shopWith((i) => ({ db: 2 * query(i), ...longPoll(i) }))
  expect(after.route.layers.p50.db! / before.route.layers.p50.db!).toBeCloseTo(2, 1)
  expect(after.route.layers.p95!.db! / before.route.layers.p95!.db!).toBeCloseTo(2, 1)
})

test('an API that 8% of the requests wait for is most of a slow request and no part of a typical one', async () => {
  const { service } = await shopWith((i) => ({ db: query(i), ...longPoll(i), ...external(i) }))
  expect(topOf(service.layers.p50)).toBe('db')
  expect(service.layers.p50.external).toBeUndefined()
  expect(topOf(service.layers.p95!)).toBe('external')
  expect(service.layers.p95!.external).toBeCloseTo(150, -1)
})

test('a cache that answers 30% of the requests is not mixed into the typical request', async () => {
  const { route } = await shopWith((i) => (i % 10 < 3 ? {} : { db: 50 }))
  expect(route.layers.p50).toMatchObject({ db: expect.closeTo(50, 0), handler: expect.closeTo(2, 0) })
})

test('with fewer than 20 requests, nothing is said about a slow one', async () => {
  const few = await shopWith((i) => ({ db: query(i) }), 19)
  expect(few.route.layers.p95).toBeNull()
  expect(totalOf(few.route.layers.p50)).toBeCloseTo(few.route.p50)
  const enough = await shopWith((i) => ({ db: query(i) }), 20)
  expect(enough.route.layers.p95).toMatchObject({ db: expect.any(Number) })
})

test('over time, each bar is about the requests of its own period', async () => {
  // The database gets slow in the second half
  const { project } = await shopWith((i) => ({ db: i < REQUESTS / 2 ? 10 : 100, ...longPoll(i) }))
  const window = windowOf('1h')
  const { buckets } = await timeSpentOf(
    db.clickhouse,
    await selectRequests(db.clickhouse, project, {}, window),
    window,
  )
  const withRequests = buckets.filter(({ count }) => count > 0)
  expect(withRequests.length).toBeLessThan(buckets.length)
  expect(withRequests[1]!.layers.p50.db).toBeCloseTo(10, 0)
  expect(withRequests.at(-2)!.layers.p95!.db).toBeCloseTo(100, 0)
  expect(buckets.at(-1)).toMatchObject({ count: 0, layers: { p50: {}, p95: null } })
})

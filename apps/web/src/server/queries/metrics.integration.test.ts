import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { MetricPoint } from '@vitthas/core'
import { schema } from '@vitthas/postgres'
import {
  createTestDatabases,
  createTestProject,
  metricPoint,
  requestSpan,
  storeMetrics,
  storeTraces,
} from '@vitthas/testing'
import { listMetrics, metricOf } from './metrics'

const MINUTE = 60_000
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>
let project: string

const store = (...points: Partial<MetricPoint>[]) =>
  storeMetrics(db.clickhouse, project, points.map(metricPoint))
const total = (metric: string) => ({ metric, kind: 'counter', cumulative: true, unit: '' }) as const
const detailOf = (name: string, query: { by?: string; service?: string } = {}) =>
  metricOf(db, project, name, { range: '1h', ...query })
const valuesOf = async (name: string, query?: { by?: string; service?: string }) => {
  const detail = await detailOf(name, query)
  return Object.fromEntries(detail!.lines.map((line) => [line.name, line.value]))
}

beforeAll(async () => {
  db = await createTestDatabases()
  project = (await createTestProject(db.postgres)).project.id
})
afterAll(() => db.drop())

test('a counter shows how much it grew, also across a restart and with several processes', async () => {
  const orders = total('orders.created')
  const started = NOW - 24 * 60 * MINUTE
  await store(
    // Counting since yesterday, so the first 100 happened before this range
    { ...orders, startMs: started, timeMs: NOW - 58 * MINUTE, value: 100 },
    { ...orders, startMs: started, timeMs: NOW - 40 * MINUTE, value: 107 },
    // Restarted. It counts from zero again, and all of it is new.
    { ...orders, startMs: NOW - 30 * MINUTE, timeMs: NOW - 29 * MINUTE, value: 3 },
    { ...orders, startMs: NOW - 30 * MINUTE, timeMs: NOW - 10 * MINUTE, value: 5 },
    // Another process at the same time
    { ...orders, instance: 'shop-2', startMs: NOW - 20 * MINUTE, timeMs: NOW - 15 * MINUTE, value: 2 },
    { ...orders, instance: 'shop-2', startMs: NOW - 20 * MINUTE, timeMs: NOW - 9 * MINUTE, value: 2 },
  )
  expect(await valuesOf('orders.created')).toEqual({ '': 14 })
  expect(await valuesOf('orders.created', { by: 'instance' })).toEqual({ 'shop-1': 12, 'shop-2': 2 })
})

test('a counter that starts over without saying so does not go below zero', async () => {
  const jobs = total('jobs.done')
  await store(
    { ...jobs, timeMs: NOW - 30 * MINUTE, value: 50 },
    { ...jobs, timeMs: NOW - 20 * MINUTE, value: 60 },
    { ...jobs, timeMs: NOW - 10 * MINUTE, value: 4 },
  )
  expect(await valuesOf('jobs.done')).toEqual({ '': 14 })
})

test('counts since the last export are added up as they are', async () => {
  const sent = { ...total('emails.sent'), cumulative: false }
  await store(
    { ...sent, timeMs: NOW - 30 * MINUTE, value: 4, attributes: { plan: 'pro' } },
    { ...sent, timeMs: NOW - 10 * MINUTE, value: 5, attributes: { plan: 'free' } },
    { ...sent, timeMs: NOW - 9 * MINUTE, value: 1, attributes: {} },
  )
  expect(await valuesOf('emails.sent')).toEqual({ '': 10 })
  expect((await detailOf('emails.sent'))!.dimensions).toEqual(['attributes.plan'])
  expect(await valuesOf('emails.sent', { by: 'attributes.plan' })).toEqual({ free: 5, pro: 4, '': 1 })
})

test('a gauge shows its average, one line per service because their average describes neither, and a gap where nothing was measured', async () => {
  await store(
    { timeMs: NOW - 10 * MINUTE, value: 100 },
    { timeMs: NOW - 10 * MINUTE + 1, value: 200 },
    { timeMs: NOW - 10 * MINUTE, value: 900, service: 'worker', instance: 'worker-1' },
  )
  const detail = (await detailOf('process.memory.usage'))!
  expect(detail).toMatchObject({ by: 'service', dimensions: ['service', 'instance'], unit: 'By' })
  expect(detail.lines.map(({ name, value }) => [name, value])).toEqual([
    ['worker', 900],
    ['shop', 150],
  ])
  expect(detail.lines[0]!.values.filter((value) => value !== null)).toEqual([900])
  expect(await valuesOf('process.memory.usage', { service: 'shop' })).toEqual({ '': 150 })
  expect(await valuesOf('process.memory.usage', { by: 'none' })).toEqual({ '': 400 })
})

test('a histogram shows percentiles of what was measured in the range only', async () => {
  const histogram = {
    metric: 'email.duration',
    unit: 'ms',
    kind: 'histogram',
    cumulative: true,
    startMs: NOW - 24 * 60 * MINUTE,
  } as const
  await store(
    {
      ...histogram,
      timeMs: NOW - 50 * MINUTE,
      count: 1000,
      sum: 900_000,
      buckets: new Map([
        [10, 0],
        [100, 0],
        [Number.POSITIVE_INFINITY, 1000],
      ]),
    },
    {
      ...histogram,
      timeMs: NOW - 20 * MINUTE,
      count: 1100,
      sum: 905_000,
      buckets: new Map([
        [10, 50],
        [100, 50],
        [Number.POSITIVE_INFINITY, 1000],
      ]),
    },
  )
  expect(await valuesOf('email.duration')).toEqual({ p95: 91, p50: 10, p99: expect.closeTo(98.2) })
})

test('the list has one number and a trend for each metric, in alphabetical order', async () => {
  const metrics = await listMetrics(db.clickhouse, project, { range: '1h' })
  expect(metrics.map(({ name, service, kind, value }) => [name, service, kind, value])).toEqual([
    ['email.duration', 'shop', 'histogram', 91],
    ['emails.sent', 'shop', 'counter', 10],
    ['jobs.done', 'shop', 'counter', 14],
    ['orders.created', 'shop', 'counter', 14],
    ['process.memory.usage', 'shop', 'gauge', 150],
    ['process.memory.usage', 'worker', 'gauge', 900],
  ])
  expect(metrics[1]!.trend.reduce<number>((sum, value) => sum + (value ?? 0), 0)).toBe(10)
  expect(await listMetrics(db.clickhouse, crypto.randomUUID(), { range: '1h' })).toEqual([])
})

test('only the largest lines are shown, and it says how many were left out', async () => {
  await store(
    ...Array.from({ length: 12 }, (_, i) => ({
      ...total('requests.by_customer'),
      cumulative: false,
      value: i + 1,
      attributes: { customer: `c${i + 1}` },
    })),
  )
  const detail = (await detailOf('requests.by_customer', { by: 'attributes.customer' }))!
  expect(detail.lines.map(({ name }) => name)).toEqual(['c12', 'c11', 'c10', 'c9', 'c8'])
  expect(detail.hidden).toBe(7)
})

test('a metric keeps its description when the range is empty, an unknown one does not exist, and deploys come along', async () => {
  await store({ metric: 'old', description: 'Measured yesterday', timeMs: NOW - 20 * 60 * MINUTE, value: 1 })
  expect(await detailOf('old')).toMatchObject({ description: 'Measured yesterday', lines: [] })
  expect(await detailOf('never.sent')).toBeNull()

  const deploy = { projectId: project, service: 'shop', environment: 'default', source: 'detected' as const }
  await db.postgres.insert(schema.deployment).values([
    { ...deploy, version: '1.0.0', deployedAt: new Date(NOW - 5 * 60 * MINUTE) },
    { ...deploy, version: '1.1.0', deployedAt: new Date(NOW - 10 * MINUTE) },
  ])
  expect((await detailOf('orders.created'))!.deploys.map(({ version }) => version)).toEqual(['1.1.0'])
})

test('a short range has no holes, even though apps send their metrics only once a minute', async () => {
  const from = Math.floor(NOW / MINUTE) * MINUTE - 30 * MINUTE
  const everyMinute = Array.from({ length: 6 }, (_, i) => ({ timeMs: from + i * MINUTE, value: 100 }))
  await store(...everyMinute.map((point) => ({ metric: 'pool.size', ...point })))
  const detail = await metricOf(db, project, 'pool.size', { range: `${from}-${from + 5 * MINUTE}` })
  expect(detail).toMatchObject({ bucketMs: MINUTE, lines: [{ values: Array(5).fill(100) }] })
})

test('a histogram leads to the requests with the highest values, and a counter to the latest', async () => {
  const requests = Array.from({ length: 3 }, () => requestSpan())
  await storeTraces(
    db.clickhouse,
    project,
    requests.map((request) => [request]),
  )
  const [first, second, third] = requests.map(({ traceId }) => traceId) as [string, string, string]
  const taken = (minutesAgo: number, value: number, traceId: string) => ({
    timeMs: NOW - minutesAgo * MINUTE,
    value,
    traceId,
    spanId: null,
  })
  const exemplars = [
    taken(20, 90, first),
    taken(19, 700, second),
    taken(18, 40, third),
    taken(17, 60, second),
  ]
  const expired = taken(16, 9_000, 'f'.repeat(32))
  await store(
    // The same measurement can come again with every point
    { metric: 'email.duration', kind: 'histogram', timeMs: NOW - 15 * MINUTE, exemplars },
    {
      metric: 'email.duration',
      kind: 'histogram',
      timeMs: NOW - 14 * MINUTE,
      exemplars: [...exemplars, expired],
    },
    { metric: 'emails.done', kind: 'counter', timeMs: NOW - 15 * MINUTE, exemplars },
  )
  const examplesOf = async (name: string) =>
    (await detailOf(name))!.examples.map(({ value, request }) => [value, request.id])
  expect(await examplesOf('email.duration')).toEqual([
    [700, second],
    [90, first],
    [40, third],
  ])
  expect(await examplesOf('emails.done')).toEqual([
    [60, second],
    [40, third],
    [90, first],
  ])
})

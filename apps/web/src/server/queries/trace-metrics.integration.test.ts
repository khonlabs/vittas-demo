import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { MetricPoint } from '@vitthas/core'
import { createTestDatabases, metricPoint, requestSpan, storeMetrics, storeTrace } from '@vitthas/testing'
import { traceMetricsOf } from './trace-metrics'

const SECOND = 1_000
const HOUR = 3_600 * SECOND
const STARTED = Date.now() - HOUR

let db: Awaited<ReturnType<typeof createTestDatabases>>
let project: string

const store = (...points: Partial<MetricPoint>[]) =>
  storeMetrics(db.clickhouse, project, points.map(metricPoint))
const at = (seconds: number) => ({ timeMs: STARTED + seconds * SECOND })

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

/** Each test has its own project, so the usual values of one don't depend on the others */
const requestOf = async (span: Parameters<typeof requestSpan>[0] = {}) => {
  project = crypto.randomUUID()
  const request = requestSpan({ startMs: STARTED, durationMs: 2 * SECOND, ...span })
  await storeTrace(db.clickhouse, project, [request])
  return request
}
const readingsOf = async (traceId: string) => {
  const { processes } = await traceMetricsOf(db.clickhouse, project, traceId)
  return processes.map(({ service, instance, readings }) => ({
    process: `${service} ${instance}`,
    readings: readings.map(({ name, value, usual }) => [name, value, usual]),
  }))
}

test('a request shows what its own code measured, once and in order, and nothing of other requests', async () => {
  const { traceId, spanId } = await requestOf()
  const own = { timeMs: STARTED + SECOND, value: 120, traceId, spanId }
  const other = { ...own, traceId: 'f'.repeat(32), value: 999 }
  await store(
    { metric: 'email.duration', unit: 'ms', kind: 'histogram', ...at(20), exemplars: [other, own] },
    { metric: 'email.duration', unit: 'ms', kind: 'histogram', ...at(50), exemplars: [own] },
    {
      metric: 'orders.created',
      unit: '',
      kind: 'counter',
      ...at(20),
      attributes: { plan: 'pro' },
      exemplars: [{ ...own, timeMs: STARTED + 100, value: 1, spanId: null }],
    },
  )
  const { measured } = await traceMetricsOf(db.clickhouse, project, traceId)
  expect(measured).toEqual([
    {
      name: 'orders.created',
      description: '',
      unit: '',
      service: 'shop',
      attributes: { plan: 'pro' },
      ts: STARTED + 100,
      value: 1,
      spanId: null,
    },
    {
      name: 'email.duration',
      description: '',
      unit: 'ms',
      service: 'shop',
      attributes: {},
      ts: STARTED + SECOND,
      value: 120,
      spanId,
    },
  ])
})

test('a request shows the reading of its own process that covers it, next to the usual one', async () => {
  const { traceId } = await requestOf()
  await store(
    ...[-3600, -1800, -900].map((seconds) => ({ ...at(seconds), value: 100 })),
    { ...at(-10), value: 110 },
    // The first one after the request is about the time in which it ran
    { ...at(20), value: 900 },
    { ...at(50), value: 5_000 },
    { ...at(20), value: 7_000, instance: 'shop-2' },
  )
  expect(await readingsOf(traceId)).toEqual([
    { process: 'shop shop-1', readings: [['process.memory.usage', 900, 100]] },
  ])
})

test('a job that runs for long shows the highest reading of that time', async () => {
  const { traceId } = await requestOf({ durationMs: 90 * SECOND })
  await store(
    { ...at(20), value: 5 },
    { ...at(50), value: 80 },
    { ...at(80), value: 6 },
    { ...at(110), value: 7 },
  )
  expect(await readingsOf(traceId)).toEqual([
    { process: 'shop shop-1', readings: [['process.memory.usage', 80, null]] },
  ])
})

test('a process that stopped reporting shows its last reading, unless that is too old to say anything', async () => {
  const { traceId } = await requestOf()
  await store(
    { ...at(-20), value: 300 },
    { ...at(-50), value: 200 },
    { metric: 'queue.length', ...at(-600), value: 9 },
  )
  expect(await readingsOf(traceId)).toEqual([
    { process: 'shop shop-1', readings: [['process.memory.usage', 300, 250]] },
  ])
})

test('an app that does not name its process shows no readings, and an unknown trace shows nothing', async () => {
  const { traceId } = await requestOf({ instance: '' })
  await store({ ...at(20), instance: '', value: 1 })
  const nothing = { measured: [], processes: [] }
  expect(await traceMetricsOf(db.clickhouse, project, traceId)).toEqual(nothing)
  expect(await traceMetricsOf(db.clickhouse, project, '9'.repeat(32))).toEqual(nothing)
})

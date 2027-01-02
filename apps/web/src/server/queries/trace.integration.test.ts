import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject, requestSpan, storeTrace } from '@vittas/testing'
import { traceOf } from './trace'

const MINUTE = 60_000
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>
let projectId: string

const deploy = (minutesAgo: number, more: Partial<typeof schema.deployment.$inferInsert>) =>
  db.postgres.insert(schema.deployment).values({
    projectId,
    service: 'shop',
    environment: 'production',
    version: '1',
    source: 'reported',
    message: `${minutesAgo} minutes ago`,
    deployedAt: new Date(NOW - minutesAgo * MINUTE),
    ...more,
  })

const request = (minutesAgo: number, span: Partial<Span>) =>
  requestSpan({ service: 'shop', startMs: NOW - minutesAgo * MINUTE, ...span })

async function deployOf(...spans: [Span, ...Span[]]) {
  const { traceId } = await storeTrace(db.clickhouse, projectId, spans)
  return (await traceOf(db, projectId, traceId))?.deploy
}

beforeAll(async () => {
  db = await createTestDatabases()
  projectId = (await createTestProject(db.postgres)).project.id
  await deploy(90, { version: '1' })
  await deploy(60, { version: '2' })
  await deploy(40, { version: '3-rc1', environment: 'staging' })
  await deploy(30, { version: '1' })
  await deploy(20, { version: '7', service: 'payments' })
})
afterAll(() => db.drop())

test('a request names the deploy of its own version and environment, not the latest one before it', async () => {
  const onVersion = (serviceVersion: string, minutesAgo: number, environment = 'production') =>
    deployOf(request(minutesAgo, { serviceVersion, environment }))
  expect(await onVersion('2', 35)).toMatchObject({ version: '2', environment: 'production' })
  expect(await onVersion('3-rc1', 35, 'staging')).toMatchObject({ version: '3-rc1' })
  // Version 1 ran twice, and version 2 still finished a request after it was replaced
  expect(await onVersion('1', 70)).toMatchObject({ message: '90 minutes ago' })
  expect(await onVersion('1', 25)).toMatchObject({ message: '30 minutes ago' })
  expect(await onVersion('2', 29)).toMatchObject({ version: '2' })
  expect(await onVersion('unknown', 5)).toBeNull()
})

test('a request through several services names the one that was deployed last', async () => {
  const entry = request(10, { serviceVersion: '1' })
  const payment = request(10, {
    traceId: entry.traceId,
    parentSpanId: entry.spanId,
    service: 'payments',
    serviceVersion: '7',
  })
  expect(await deployOf(entry, payment)).toMatchObject({ service: 'payments', version: '7' })
})

test('a called service with a clock that is seconds behind is still drawn inside the call to it', async () => {
  const entry = request(10, { serviceVersion: '1', durationMs: 100 })
  const { traceId, startMs } = entry
  const call = request(10, {
    traceId,
    parentSpanId: entry.spanId,
    kind: 'client',
    layer: 'external',
    startMs: startMs + 10,
    durationMs: 80,
  })
  const payment = request(10, {
    traceId,
    parentSpanId: call.spanId,
    service: 'payments',
    startMs: startMs - 5_000,
    durationMs: 60,
  })
  await storeTrace(db.clickhouse, projectId, [entry, call, payment])
  const found = await traceOf(db, projectId, traceId)
  expect(found?.spans.map(({ service, start }) => [service, Math.round(start)])).toEqual([
    ['shop', 0],
    ['shop', 10],
    ['payments', 20],
  ])
})

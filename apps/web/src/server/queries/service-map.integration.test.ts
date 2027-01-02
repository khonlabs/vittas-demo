import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createTestDatabases, createTestProject, requestSpan, storeTraces } from '@vittas/testing'
import { serviceMapOf } from './service-map'

const DAY = 24 * 60 * 60_000
const MIDNIGHT = Math.floor(Date.now() / DAY) * DAY

let db: Awaited<ReturnType<typeof createTestDatabases>>

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

test('a request that goes on after midnight still shows who called whom, also when it is days old', async () => {
  const { project } = await createTestProject(db.postgres)
  for (const [caller, service, midnight] of [
    ['gateway', 'orders', MIDNIGHT],
    ['cron', 'reports', MIDNIGHT - 5 * DAY],
  ] as const) {
    const first = requestSpan({
      service: caller,
      startMs: midnight - 100,
      durationMs: 300,
      attributes: { 'http.route': `/${caller}` },
    })
    const second = requestSpan({
      service,
      traceId: first.traceId,
      parentSpanId: first.spanId,
      startMs: midnight + 50,
      attributes: { 'db.system.name': 'postgresql' },
    })
    await storeTraces(db.clickhouse, project.id, [[first, second]])
  }
  expect(await serviceMapOf(db.clickhouse, project.id, { range: '7d' })).toEqual({
    calls: [
      { from: 'gateway', to: 'orders' },
      { from: 'cron', to: 'reports' },
    ],
    stores: [
      { service: 'orders', system: 'postgresql' },
      { service: 'reports', system: 'postgresql' },
    ],
  })
})

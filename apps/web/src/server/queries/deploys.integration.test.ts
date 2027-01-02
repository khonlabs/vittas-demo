import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { Layer } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject, requestSpan, storeTraces } from '@vittas/testing'
import { deployDetailOf } from './deploys'

const MINUTE = 60_000
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

/** A request that spends this time in one layer, and 10 ms in its handler */
function request(serviceVersion: string, minutesAgo: number, layer: Layer, ms: number) {
  const startMs = NOW - minutesAgo * MINUTE
  const root = requestSpan({ serviceVersion, startMs, layer: 'handler', durationMs: ms + 10 })
  const step = requestSpan({
    serviceVersion,
    traceId: root.traceId,
    parentSpanId: root.spanId,
    kind: 'internal',
    startMs,
    layer,
    durationMs: ms,
  })
  return [root, step] satisfies [typeof root, typeof step]
}

test('one request that waited a minute for another service does not hide that the database got slower', async () => {
  const { project } = await createTestProject(db.postgres)
  const spread = (count: number, from: number, to: number) =>
    Array.from({ length: count }, (_, i) => from + ((to - from) * i) / count)
  await storeTraces(db.clickhouse, project.id, [
    ...spread(60, 110, 62).map((ago) => request('1.0.0', ago, 'db', 50)),
    ...spread(60, 58, 1).map((ago) => request('1.1.0', ago, 'db', 100)),
    request('1.1.0', 30, 'external', 60_000),
  ])
  const [deploy] = await db.postgres
    .insert(schema.deployment)
    .values({
      projectId: project.id,
      service: 'shop',
      environment: 'production',
      source: 'reported',
      version: '1.1.0',
      deployedAt: new Date(NOW - 60 * MINUTE),
    })
    .returning({ id: schema.deployment.id })
  const detail = await deployDetailOf(db, project, deploy!.id)
  const [route] = detail!.routes
  // On average, the other service would take 984 ms more and the database only 48 ms
  expect(route).toMatchObject({ verdict: 'slower', topLayer: 'db' })
  expect(route!.topLayerDelta).toBeWithin(45, 65)
})

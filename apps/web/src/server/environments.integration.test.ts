import { afterAll, beforeAll, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import type { AssembledTrace, Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  logLine,
  requestSpan,
  storeLogs,
  storeTrace,
  storeTraces,
} from '@vittas/testing'
import type { App } from './app'
import { createTestApp, signUp } from './test-app'

const MINUTE = 60_000
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let cookie = ''

const api = () => treaty(app, { headers: { cookie }, parseDate: false }).api
const shop = () => api().projects({ project: 'shop' })

/** A client calls `gateway`, which calls another service. A failed one throws the same error everywhere. */
function call(
  environment: string,
  durationMs: number,
  { failed = false, service = 'orders' } = {},
): [Span, ...Span[]] {
  const startMs = NOW - 10 * MINUTE
  const gateway = requestSpan({ service: 'gateway', environment, startMs, durationMs, failed })
  const called = requestSpan({
    traceId: gateway.traceId,
    parentSpanId: gateway.spanId,
    service,
    environment,
    startMs,
    durationMs,
    failed,
    exceptions: failed ? [exceptionIn('checkout')] : [],
  })
  return [gateway, called]
}

/** Both failed with the same error, so only the environment tells them apart. */
let live: AssembledTrace
let tested: AssembledTrace
const fingerprintIn = ({ exceptions }: AssembledTrace) => exceptions[0]!.fingerprint

beforeAll(async () => {
  db = await createTestDatabases()
  app = createTestApp(db)
  cookie = await signUp(app)
  const { id: projectId } = (await createTestProject(db.postgres, 'Shop')).project
  live = await storeTrace(db.clickhouse, projectId, call('production', 100, { failed: true }))
  tested = await storeTrace(db.clickhouse, projectId, call('staging', 900, { failed: true }))
  await storeTraces(db.clickhouse, projectId, [
    ...Array.from({ length: 4 }, () => call('production', 100)),
    ...Array.from({ length: 2 }, () => call('staging', 900, { service: 'mocks' })),
  ])
  await storeLogs(db.clickhouse, projectId, [
    logLine({ timeMs: NOW - MINUTE, message: 'Paid', environment: 'production' }),
    logLine({ timeMs: NOW - MINUTE, message: 'Paid with a test card', environment: 'staging' }),
  ])
  await db.postgres.insert(schema.deployment).values(
    ['production', 'staging'].map((environment) => ({
      projectId,
      service: 'orders',
      environment,
      version: `1-${environment}`,
      source: 'reported' as const,
      deployedAt: new Date(NOW - 20 * MINUTE),
    })),
  )
  await db.postgres.insert(schema.issue).values(
    [
      { environment: 'production', fingerprint: fingerprintIn(live) },
      { environment: 'staging', fingerprint: fingerprintIn(tested) },
    ].map((where) => ({
      ...where,
      projectId,
      kind: 'error' as const,
      title: 'TypeError',
      service: 'orders',
      evidence: [],
      firstSeenAt: new Date(NOW),
      lastSeenAt: new Date(NOW),
    })),
  )
})
afterAll(() => db.drop())

test('every page shows only the environment it is asked for, and all of them without one', async () => {
  const on = async (environment?: string) => {
    const query = { range: '1h' as const, environment }
    const part = { environment }
    const [overview, timeline, points, requests, routes, map, logs, errors, issues, deploys] =
      await Promise.all([
        shop().overview.get({ query }),
        shop().timeline.get({ query }),
        shop().points.get({ query }),
        shop().requests.get({ query }),
        shop().routes.get({ query }),
        shop()['service-map'].get({ query }),
        shop().logs.get({ query }),
        shop().errors.get({ query: part }),
        shop().issues.get({ query: part }),
        shop().deploys.get({ query: part }),
      ])
    return {
      overview: overview.data?.stats.count,
      timeline: timeline.data?.buckets.reduce((sum, { count }) => sum + count, 0),
      points: points.data?.id.length,
      requests: requests.data?.total,
      slowest: Math.max(...(routes.data ?? []).map(({ p95 }) => Math.round(p95 ?? 0))),
      called: map.data?.calls.map(({ to }) => to).toSorted(),
      logs: logs.data?.total,
      errors: errors.data?.map((error) => error.environment).toSorted(),
      issues: issues.data?.map((issue) => issue.environment).toSorted(),
      deploys: deploys.data?.map((deploy) => deploy.version).toSorted(),
    }
  }
  expect(await on('production')).toEqual({
    overview: 5,
    timeline: 5,
    points: 5,
    requests: 5,
    slowest: 100,
    called: ['orders'],
    logs: 1,
    errors: ['production'],
    issues: ['production'],
    deploys: ['1-production'],
  })
  expect(await on('staging')).toEqual({
    overview: 3,
    timeline: 3,
    points: 3,
    requests: 3,
    slowest: 900,
    called: ['mocks', 'orders'],
    logs: 1,
    errors: ['staging'],
    issues: ['staging'],
    deploys: ['1-staging'],
  })
  expect(await on()).toMatchObject({
    overview: 8,
    requests: 8,
    logs: 2,
    errors: ['production', 'staging'],
    issues: ['production', 'staging'],
    deploys: ['1-production', '1-staging'],
  })
})

test('a project names its environments and the one that users are on, and an error the others that have it too', async () => {
  const { data: projects } = await api().projects.get()
  expect(projects).toMatchObject([
    { environments: expect.arrayContaining(['production', 'staging']), mainEnvironment: 'production' },
  ])

  const { data: error } = await shop()
    .errors({ fingerprint: fingerprintIn(live) })
    .get()
  expect(error).toMatchObject({
    group: { environment: 'production', count: 1 },
    elsewhere: [{ environment: 'staging', fingerprint: fingerprintIn(tested) }],
  })
})

test('a request is compared with the others of its route in the same environment', async () => {
  const usual = async ({ traceId }: AssembledTrace) =>
    (await shop().traces({ trace: traceId }).get()).data?.routeP50
  expect(await usual(live)).toBeCloseTo(100)
  expect(await usual(tested)).toBeCloseTo(900)
})

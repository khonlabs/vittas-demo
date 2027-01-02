import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { rawAs } from '@vittas/clickhouse'
import type { Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  requestSpan,
  storeErrorIssue,
  storeTraces,
} from '@vittas/testing'
import { eq } from 'drizzle-orm'
import { testContext } from '../test-context'
import { detectIssues, detectIssuesOf } from './detect-issues'

const MINUTE = 60_000
/** The start of a minute. Slow requests are counted by the minute, so where a slow stretch begins depends on it. */
const NOW = Math.floor(Date.now() / MINUTE) * MINUTE
const DEPLOYED = 90

let db: Awaited<ReturnType<typeof createTestDatabases>>

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

type Call = {
  environment?: string
  /** Time the orders service spends itself */
  ms: number
  gateway?: string
  orders?: string
  gatewayMs?: number
  failed?: boolean
  /** The function of the orders service that a failed request breaks in */
  brokenIn?: string
  path?: string
  /** Time the orders service waits for the payment provider */
  paymentMs?: number
  /** How often the orders service runs the same query */
  queries?: number
}

/** A project where gateway calls orders on every request */
async function createShop() {
  const { project } = await createTestProject(db.postgres, 'Shop')

  const deploy = async (service: string, version: string, minutesAgo: number) => {
    const [row] = await db.postgres
      .insert(schema.deployment)
      .values({
        projectId: project.id,
        service,
        version,
        environment: 'production',
        source: 'reported',
        deployedAt: new Date(NOW - minutesAgo * MINUTE),
      })
      .returning({ id: schema.deployment.id })
    return row!.id
  }

  const spansOf = (
    minutesAgo: number,
    {
      environment = 'production',
      ms,
      gateway = '1',
      orders = '1',
      gatewayMs = 5,
      failed = false,
      brokenIn = 'save',
      path = '/orders',
      paymentMs = 0,
      queries = 0,
    }: Call,
  ): [Span, ...Span[]] => {
    const startMs = NOW - minutesAgo * MINUTE
    const attributes = { 'http.route': path }
    const root = requestSpan({
      environment,
      startMs,
      failed,
      durationMs: gatewayMs + ms + paymentMs,
      service: 'gateway',
      serviceVersion: gateway,
      attributes,
    })
    const inner = requestSpan({
      environment,
      traceId: root.traceId,
      parentSpanId: root.spanId,
      startMs: startMs + 1,
      failed,
      durationMs: ms + paymentMs,
      service: 'orders',
      serviceVersion: orders,
      attributes,
      exceptions: failed ? [exceptionIn(brokenIn)] : [],
    })
    const step = (more: Partial<Span>): Span => ({
      ...inner,
      spanId: crypto.randomUUID().replaceAll('-', '').slice(0, 16),
      parentSpanId: inner.spanId,
      kind: 'client',
      startMs: startMs + 2,
      exceptions: [],
      ...more,
    })
    const payment = step({
      name: 'POST',
      layer: 'external',
      durationMs: paymentMs,
      attributes: { 'server.address': 'payments.example' },
    })
    const query = () =>
      step({
        name: 'SELECT items',
        layer: 'db',
        durationMs: ms / queries,
        attributes: { 'db.query.text': 'SELECT * FROM items WHERE order_id = $1' },
      })
    return [root, inner, ...(paymentMs > 0 ? [payment] : []), ...Array.from({ length: queries }, query)]
  }

  const issues = () =>
    db.postgres.query.issue.findMany({
      where: { projectId: project.id },
      with: { suspectDeployment: { columns: { service: true, version: true } } },
      orderBy: { kind: 'asc' },
    })

  return {
    deploy,
    /** `count` requests spread evenly between `from` and `to` minutes ago, with slightly varying speed */
    traffic: (
      count: number,
      from: number,
      to: number,
      options: Omit<Call, 'ms'> & { ms: number | ((progress: number) => number) },
    ) =>
      storeTraces(
        db.clickhouse,
        project.id,
        Array.from({ length: count }, (_, i) => {
          const ms = typeof options.ms === 'number' ? options.ms : options.ms(i / count)
          return spansOf(from + ((to - from) * i) / count, { ...options, ms: ms * (0.9 + (i % 5) * 0.05) })
        }),
      ),
    project: { ...project, healthCheckPaths: [] },
    issues,
    detect: async () => {
      await detectIssues.run(testContext(db))
      return issues()
    },
  }
}

test('during a rolling update, requests still served by the old version count as before the deploy', async () => {
  const shop = await createShop()
  await shop.deploy('orders', '2', DEPLOYED)
  await shop.traffic(30, 150, DEPLOYED, { ms: 50 })
  // Half of the requests after the deploy still run on the old version, as fast as before
  await shop.traffic(30, DEPLOYED - 5, 5, { ms: 50 })
  await shop.traffic(30, DEPLOYED - 5, 5, { ms: 200, orders: '2' })

  const [issue, ...others] = await shop.detect()
  expect(others).toEqual([])
  expect(issue).toMatchObject({
    kind: 'latency_regression',
    service: 'orders',
    suspectDeployment: { service: 'orders', version: '2' },
  })
  expect(issue!.evidence).toContainEqual(
    expect.objectContaining({ metric: 'p95', sampleSize: { before: 30, after: 30 } }),
  )
})

test('when several services deploy together, only the one that got slower itself is blamed', async () => {
  const shop = await createShop()
  await shop.deploy('gateway', '2', DEPLOYED)
  await shop.deploy('orders', '2', DEPLOYED - 1)
  await shop.traffic(30, 150, DEPLOYED, { ms: 50 })
  await shop.traffic(30, DEPLOYED - 5, 5, { ms: 50, gatewayMs: 200, gateway: '2', orders: '2' })
  expect(await shop.detect()).toMatchObject([
    { kind: 'latency_regression', suspectDeployment: { service: 'gateway' } },
  ])
})

test('when several services deploy together, one request that waited a minute in the other one changes nothing about the blame', async () => {
  const shop = await createShop()
  await shop.deploy('gateway', '2', DEPLOYED)
  await shop.deploy('orders', '2', DEPLOYED - 1)
  await shop.traffic(30, 150, DEPLOYED, { ms: 50 })
  await shop.traffic(30, DEPLOYED - 5, 5, { ms: 50, gatewayMs: 200, gateway: '2', orders: '2' })
  await shop.traffic(1, 20, 19, { ms: 60_000, gateway: '2', orders: '2' })
  expect(await shop.detect()).toMatchObject([
    { kind: 'latency_regression', suspectDeployment: { service: 'gateway' } },
  ])
})

test('when several services deploy together, the one where the errors happen is blamed', async () => {
  const shop = await createShop()
  await shop.deploy('orders', '2', DEPLOYED)
  await shop.deploy('gateway', '2', DEPLOYED - 1)
  await shop.traffic(60, 150, DEPLOYED, { ms: 50 })
  await shop.traffic(40, DEPLOYED - 5, 5, { ms: 50, gateway: '2', orders: '2' })
  await shop.traffic(20, DEPLOYED - 5, 5, { ms: 50, gateway: '2', orders: '2', failed: true })
  const [issue, ...others] = await shop.detect()
  expect(others).toEqual([])
  expect(issue).toMatchObject({
    kind: 'error_rate_regression',
    suspectDeployment: { service: 'orders' },
    evidence: [
      { id: 'E1', type: 'deployment' },
      { id: 'E2', metric: 'error_rate', before: 0, after: 1 / 3 },
      { id: 'E3', type: 'exception', exceptionType: 'TypeError', count: 20, stack: [{ fn: 'save' }] },
    ],
  })
})

test('an error that only has another fingerprint after the deploy is not blamed for more failures', async () => {
  const shop = await createShop()
  await shop.deploy('orders', '2', DEPLOYED)
  await shop.traffic(60, 150, DEPLOYED, { ms: 50 })
  await shop.traffic(10, 150, DEPLOYED, { ms: 50, failed: true, brokenIn: 'save' })
  const after = { ms: 50, orders: '2' }
  await shop.traffic(36, DEPLOYED - 5, 5, after)
  await shop.traffic(9, DEPLOYED - 5, 5, { ...after, failed: true, brokenIn: 'store' })
  await shop.traffic(15, DEPLOYED - 5, 5, { ...after, failed: true, brokenIn: 'charge' })
  const known = await db.clickhouse.query
    .table('exceptions')
    .where('project_id', 'eq', shop.project.id)
    .select(['fingerprint', rawAs<string, 'fn'>('any(stack[1].fn)', 'fn')])
    .groupBy('fingerprint')
    .execute()
  const fingerprintOf = (name: string) => known.find(({ fn }) => fn === name)!.fingerprint
  await storeErrorIssue(db.postgres, {
    projectId: shop.project.id,
    fingerprint: fingerprintOf('save'),
    others: [fingerprintOf('store')],
  })

  const issues = await shop.detect()
  const worse = issues.find(({ kind }) => kind === 'error_rate_regression')
  expect(worse!.evidence.flatMap((item) => (item.type === 'exception' ? item.stack[0]!.fn : []))).toEqual([
    'charge',
  ])
})

test('a health check that got slower is not an issue, and one that started to fail is', async () => {
  const shop = await createShop()
  await shop.deploy('orders', '2', DEPLOYED)
  await shop.traffic(60, 150, DEPLOYED, { ms: 50, path: '/health' })
  await shop.traffic(60, DEPLOYED - 5, 40, { ms: 200, orders: '2', path: '/health' })
  expect(await shop.detect()).toEqual([])

  await shop.traffic(60, 150, DEPLOYED, { ms: 50, path: '/healthz' })
  await shop.traffic(60, DEPLOYED - 5, 5, { ms: 50, orders: '2', path: '/healthz', failed: true })
  expect(await shop.detect()).toMatchObject([
    { kind: 'error_rate_regression', suspectDeployment: { service: 'orders', version: '2' } },
  ])
})

test('too few requests to conclude anything do not become an issue', async () => {
  const shop = await createShop()
  await shop.deploy('orders', '2', DEPLOYED)
  await shop.traffic(10, 150, DEPLOYED, { ms: 50 })
  await shop.traffic(10, DEPLOYED - 5, 5, { ms: 200, orders: '2' })
  expect(await shop.detect()).toEqual([])
})

test('an issue fixed by the next deploy does not reopen, but one marked resolved while still slow does', async () => {
  const shop = await createShop()
  const deployId = await shop.deploy('orders', '2', DEPLOYED)
  await shop.traffic(30, 150, DEPLOYED, { ms: 50 })
  await shop.traffic(30, DEPLOYED - 5, 40, { ms: 200, orders: '2' })
  const [found] = await shop.detect()
  const resolve = (minutesAgo: number) =>
    db.postgres
      .update(schema.issue)
      .set({ status: 'resolved', resolvedAt: new Date(NOW - minutesAgo * MINUTE), recovered: true })
      .where(eq(schema.issue.id, found!.id))

  // No new requests since it was marked as resolved. Old data does not reopen it.
  await resolve(38)
  expect(await shop.detect()).toMatchObject([{ status: 'resolved' }])

  await shop.traffic(25, 37, 25, { ms: 200, orders: '2' })
  const [reopened] = await shop.detect()
  expect(reopened).toMatchObject({
    id: found!.id,
    status: 'open',
    recovered: false,
    suspectDeploymentId: deployId,
  })
  expect(reopened!.lastSeenAt.getTime()).toBeGreaterThan(found!.lastSeenAt.getTime())

  await shop.deploy('orders', '3', 24)
  await shop.traffic(40, 23, 3, { ms: 50, orders: '3' })
  await resolve(24)
  const [resolved] = await shop.detect()
  expect(resolved!.status).toBe('resolved')
  expect(resolved!.lastSeenAt).toEqual(reopened!.lastSeenAt)
})

describe('the speed a route has by itself', () => {
  /** What a new process needs for a request that usually takes `ms`, by how many of them came before */
  const warmingUp = (ms: number, calls: number) => (progress: number) =>
    ms * (1 + 4 / Math.sqrt(1 + progress * calls))

  test('a route that is called once a minute is not slower only because the new process still warms up', async () => {
    const shop = await createShop()
    await shop.deploy('orders', '2', 45)
    await shop.traffic(120, 165, 45, { ms: 50 })
    await shop.traffic(45, 45, 0, { ms: warmingUp(50, 45), orders: '2' })
    expect(await shop.detect()).toEqual([])
  })

  test('a route that the deploy made slower is found while the new process still warms up', async () => {
    const shop = await createShop()
    await shop.deploy('orders', '2', 45)
    await shop.traffic(120, 165, 45, { ms: 50 })
    await shop.traffic(45, 45, 0, { ms: warmingUp(150, 45), orders: '2' })
    expect(await shop.detect()).toMatchObject([
      { kind: 'latency_regression', suspectDeployment: { version: '2' } },
    ])
  })

  test('a few slow minutes after a deploy are not blamed on it when the route has such minutes anyway, at any minute of the hour', async () => {
    const DAYS = 3
    const periods = DAYS * 24 * 6
    const detectAfter = async (minutes: number) => {
      const shop = await createShop()
      const deployed = 25 + minutes
      const before = deployed + 120
      await shop.deploy('orders', '2', deployed)
      await shop.traffic(3 * periods, before + periods * 10, before, {
        ms: (progress) => (Math.floor(progress * periods) % 4 === 0 ? 120 : 50),
      })
      await shop.traffic(60, before, deployed, { ms: 50 })
      await shop.traffic(60, deployed - 3, minutes + 2, { ms: 120, orders: '2' })
      return shop.detect()
    }
    // Habits are measured in periods of ten minutes, so these are all the ways in which the slow minutes can fall into them
    for (let minutes = 0; minutes < 10; minutes++) expect(await detectAfter(minutes)).toEqual([])
  })
})

describe('when a problem has ended', () => {
  test('a slow route that the next deploy fixed is resolved by itself', async () => {
    const shop = await createShop()
    await shop.deploy('orders', '2', DEPLOYED)
    await shop.traffic(60, 150, DEPLOYED, { ms: 50 })
    await shop.traffic(60, DEPLOYED, 45, { ms: 200, orders: '2' })
    expect(await shop.detect()).toMatchObject([{ status: 'open' }])

    await shop.deploy('orders', '3', 44)
    await shop.traffic(8, 44, 38, { ms: 50, orders: '3' })
    expect(await shop.detect()).toMatchObject([{ status: 'open' }])
    await shop.traffic(60, 38, 1, { ms: 50, orders: '3' })
    expect(await shop.detect()).toMatchObject([{ status: 'resolved', recovered: true, resolvedBy: null }])
  })

  test('a route that fails again as often as before the deploy is resolved by itself, unless it is ignored', async () => {
    const shop = await createShop()
    await shop.deploy('orders', '2', DEPLOYED)
    for (const path of ['/orders', '/ignored']) {
      await shop.traffic(100, 150, DEPLOYED, { ms: 50, path })
      await shop.traffic(40, DEPLOYED, 45, { ms: 50, path, orders: '2' })
      await shop.traffic(20, DEPLOYED, 45, { ms: 50, path, orders: '2', failed: true })
    }
    const [ignored] = (await shop.detect()).filter(({ title }) => title.includes('/ignored'))
    await db.postgres.update(schema.issue).set({ status: 'ignored' }).where(eq(schema.issue.id, ignored!.id))

    await shop.deploy('orders', '3', 44)
    for (const path of ['/orders', '/ignored']) await shop.traffic(100, 44, 1, { ms: 50, path, orders: '3' })
    const issues = await shop.detect()
    expect(issues.map(({ status }) => status).toSorted()).toEqual(['ignored', 'resolved'])
  })

  test('a repeated query is resolved by itself once enough requests came without it', async () => {
    const shop = await createShop()
    await shop.traffic(20, 150, 90, { ms: 50, queries: 12 })
    await shop.traffic(8, 90, 60, { ms: 50 })
    expect(await shop.detect()).toMatchObject([{ kind: 'repeated_query', status: 'open' }])
    await shop.traffic(20, 60, 5, { ms: 50 })
    expect(await shop.detect()).toMatchObject([{ status: 'resolved', recovered: true }])
  })
})

test('a slow external service is one issue with every route that waits for it, resolved half an hour after it ended', async () => {
  const shop = await createShop()
  const slow = { ms: 50, paymentMs: 3_000 }
  await shop.traffic(60, 150, 70, { ms: 50, paymentMs: 60, path: '/orders' })
  await shop.traffic(30, 70, 25, { ...slow, path: '/orders' })
  await shop.traffic(20, 60, 25, { ...slow, path: '/refunds' })
  await shop.traffic(30, 24, 1, { ms: 50, paymentMs: 60, path: '/orders' })
  const [issue, ...others] = await shop.detect()
  expect(others).toEqual([])
  expect(issue).toMatchObject({
    kind: 'slow_dependency',
    status: 'open',
    title: '2 routes wait 3.00 s for payments.example',
    evidence: [{ type: 'dependency', routes: ['GET /orders', 'GET /refunds'] }, { type: 'span' }],
  })
  const halfAnHourLater = NOW + 10 * MINUTE
  await detectIssuesOf(db, shop.project, halfAnHourLater)
  expect(await shop.issues()).toMatchObject([{ status: 'resolved', recovered: true }])
})

describe('when a route gets worse some time after a deploy that was fine', () => {
  const OUTAGE = 60

  test('a slow external service is the issue, and neither the deploy before nor the one after is blamed', async () => {
    const shop = await createShop()
    await shop.deploy('orders', '2', DEPLOYED)
    await shop.deploy('gateway', '2', OUTAGE - 5)
    await shop.traffic(60, 150, DEPLOYED, { ms: 50, paymentMs: 60 })
    await shop.traffic(60, DEPLOYED, OUTAGE, { ms: 50, paymentMs: 60, orders: '2' })
    await shop.traffic(30, OUTAGE, OUTAGE - 5, { ms: 50, paymentMs: 3_000, orders: '2' })
    await shop.traffic(60, OUTAGE - 5, 40, { ms: 50, paymentMs: 3_000, orders: '2', gateway: '2' })

    const issues = await shop.detect()
    expect(issues).toMatchObject([
      {
        kind: 'slow_dependency',
        service: 'orders',
        suspectDeployment: null,
      },
    ])
    expect(issues[0]!.firstSeenAt).toEqual(new Date(NOW - OUTAGE * MINUTE + 1))
    expect(issues[0]!.evidence).toMatchObject([
      { type: 'dependency', target: 'payments.example', typicalMs: 3_000, usualMs: 60, sampleSize: 90 },
      { type: 'span' },
    ])
  })

  test('a slow external service that a deploy started to call is blamed on the deploy', async () => {
    const shop = await createShop()
    await shop.deploy('orders', '2', DEPLOYED)
    await shop.traffic(60, 150, DEPLOYED, { ms: 50 })
    await shop.traffic(60, DEPLOYED, 40, { ms: 50, paymentMs: 3_000, orders: '2' })
    expect(await shop.detect()).toMatchObject([
      { kind: 'latency_regression', suspectDeployment: { version: '2' } },
      { kind: 'slow_dependency', suspectDeployment: { version: '2' } },
    ])
  })

  test('a sudden slowdown in our own code is still reported, without blaming the deploy', async () => {
    const shop = await createShop()
    await shop.deploy('orders', '2', DEPLOYED)
    await shop.traffic(60, 150, DEPLOYED, { ms: 50 })
    await shop.traffic(60, DEPLOYED, OUTAGE, { ms: 50, orders: '2' })
    await shop.traffic(60, OUTAGE, 5, { ms: 400, orders: '2' })
    const [issue, ...others] = await shop.detect()
    expect(others).toEqual([])
    expect(issue).toMatchObject({
      kind: 'latency_regression',
      service: 'orders',
      suspectDeployment: null,
    })
    expect(issue!.firstSeenAt).toEqual(new Date(NOW - OUTAGE * MINUTE))
    expect(issue!.evidence.some(({ type }) => type === 'deployment')).toBe(false)
  })

  test('a route that gets slower little by little after a deploy, like a memory leak, is blamed on it', async () => {
    const shop = await createShop()
    await shop.deploy('orders', '2', DEPLOYED)
    await shop.traffic(60, 150, DEPLOYED, { ms: 50 })
    await shop.traffic(120, DEPLOYED, 5, { ms: (progress) => 50 * (1 + 5 * progress), orders: '2' })
    expect(await shop.detect()).toMatchObject([
      { kind: 'latency_regression', suspectDeployment: { service: 'orders', version: '2' } },
    ])
  })

  test('a deploy that made a route slower keeps the blame, measured without the outage that followed', async () => {
    const shop = await createShop()
    await shop.deploy('orders', '2', DEPLOYED)
    await shop.traffic(60, 150, DEPLOYED, { ms: 50 })
    await shop.traffic(60, DEPLOYED, OUTAGE, { ms: 200, orders: '2' })
    await shop.traffic(60, OUTAGE, 5, { ms: 200, paymentMs: 5_000, orders: '2' })
    const [regression, outage, ...others] = await shop.detect()
    expect(others).toEqual([])
    expect(outage).toMatchObject({ kind: 'slow_dependency', suspectDeployment: null })
    expect(regression).toMatchObject({ kind: 'latency_regression', suspectDeployment: { version: '2' } })
    const p95 = regression!.evidence.find((item) => item.type === 'metric' && item.metric === 'p95')
    expect(p95).toMatchObject({ after: expect.closeTo(225, -1) })
  })
})

describe('with production and staging', () => {
  test('a slow external service in production is an issue, however fast the one that staging calls is', async () => {
    const shop = await createShop()
    await shop.traffic(60, 150, 60, { ms: 50, paymentMs: 60 })
    await shop.traffic(40, 60, 40, { ms: 50, paymentMs: 3_000 })
    // Most calls go to a test account that answers at once
    await shop.traffic(400, 150, 40, { ms: 50, paymentMs: 60, environment: 'staging' })
    expect(await shop.detect()).toMatchObject([
      {
        kind: 'slow_dependency',
        environment: 'production',
        evidence: [{ type: 'dependency', typicalMs: 3_000, usualMs: 60 }, { type: 'span' }],
      },
    ])
  })

  test('a query that repeats in both is an issue in each, blamed on the deploy of that environment', async () => {
    const shop = await createShop()
    await shop.deploy('orders', '2', DEPLOYED)
    await shop.traffic(20, 150, DEPLOYED, { ms: 50 })
    await shop.traffic(20, DEPLOYED, 5, { ms: 50, queries: 12, orders: '2' })
    await shop.traffic(20, 150, 5, { ms: 50, queries: 12, orders: '2', environment: 'staging' })
    const found = await shop.detect()
    const repeated = found
      .filter(({ kind }) => kind === 'repeated_query')
      .toSorted((a, b) => a.environment.localeCompare(b.environment))
    expect(repeated).toMatchObject([
      { environment: 'production', suspectDeployment: { version: '2' } },
      { environment: 'staging', suspectDeployment: null },
    ])
    expect(new Set(repeated.map(({ fingerprint }) => fingerprint)).size).toBe(2)
  })
})

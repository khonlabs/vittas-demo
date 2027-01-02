import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import type { RequestFilter, RouteGroup } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  requestSpan,
  storeErrorIssue,
  storeTrace,
} from '@vittas/testing'
import type { App } from './app'
import { openErrorCounts } from './queries/errors'
import { createTestApp, signUp } from './test-app'

const MINUTE = 60_000
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let cookie = ''
let projectId: string

const api = () => treaty(app, { headers: { cookie }, parseDate: false }).api
const shop = () => api().projects({ project: 'shop' })

type Failure = { minutesAgo: number; message?: string; project?: string }

/** A client calls `gateway`, which calls `orders`, and `orders` fails in `fn`. */
function fail(fn: string, { minutesAgo, message, project = projectId }: Failure) {
  const startMs = NOW - minutesAgo * MINUTE - 100
  const gateway = requestSpan({ service: 'gateway', startMs, durationMs: 100, failed: true })
  return storeTrace(db.clickhouse, project, [
    gateway,
    requestSpan({
      traceId: gateway.traceId,
      parentSpanId: gateway.spanId,
      service: 'orders',
      framework: 'nestjs',
      startMs: startMs + 20,
      durationMs: 80,
      failed: true,
      exceptions: [exceptionIn(fn, message)],
    }),
  ])
}
const succeed = (minutesAgo: number, durationMs: number, project = projectId) =>
  storeTrace(db.clickhouse, project, [
    requestSpan({ service: 'gateway', startMs: NOW - minutesAgo * MINUTE, durationMs }),
  ])

/** What the worker would have saved. */
const saveIssue = (fingerprint: string, more: Partial<Parameters<typeof storeErrorIssue>[1]> = {}) =>
  storeErrorIssue(db.postgres, { projectId, fingerprint, service: 'orders', ...more })

beforeAll(async () => {
  db = await createTestDatabases()
  app = createTestApp(db)
  cookie = await signUp(app)
  projectId = (await createTestProject(db.postgres, 'Shop')).project.id
})
afterAll(() => db.drop())

describe('errors', () => {
  let coupon: string
  let stock: string

  beforeAll(async () => {
    await fail('applyCoupon', { minutesAgo: 30 * 60, message: 'coupon 1 expired' })
    await fail('applyCoupon', { minutesAgo: 90, message: 'coupon 2 expired' })
    const latest = await fail('applyCoupon', { minutesAgo: 5, message: 'coupon 3 expired' })
    const other = await fail('reserveStock', { minutesAgo: 60 })
    coupon = latest.exceptions[0]!.fingerprint
    stock = other.exceptions[0]!.fingerprint
  })

  test('a new error shows up without waiting for the worker, and only the last 24 hours count', async () => {
    const { data } = await shop().errors.get({ query: {} })
    expect(data?.map((group) => [group.fingerprint, group.count, group.status])).toEqual([
      [coupon, 2, 'open'],
      [stock, 1, 'open'],
    ])
    expect(data?.[0]).toMatchObject({
      message: 'coupon 3 expired',
      service: 'orders',
      firstSeen: NOW - 30 * 60 * MINUTE,
      lastSeen: NOW - 5 * MINUTE,
      suspectDeploy: null,
    })
    expect(data?.[0]?.trend).toHaveLength(24)
    expect(data?.[0]?.trend.slice(-2)).toEqual([1, 1])
    expect((await shop().errors.get({ query: { service: 'gateway' } })).data).toEqual([])
  })

  test('shows why errors are in one group, and which requests hit it', async () => {
    const { data } = await shop().errors({ fingerprint: coupon }).get()
    expect(data).toMatchObject({
      group: { fingerprint: coupon, count: 2 },
      stack: [{ fn: 'applyCoupon', file: 'src/orders.ts' }],
      rawMessages: ['coupon 3 expired', 'coupon 2 expired', 'coupon 1 expired'],
      grouping: { type: 'TypeError', message: 'coupon <num> expired', place: ['applyCoupon @ orders'] },
    })
    // Shows where the request entered the system, not the service that failed
    expect(data?.traces.map((trace) => trace.service)).toEqual(['gateway', 'gateway', 'gateway'])
    expect(data?.buckets.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(2)
    expect((await shop().errors({ fingerprint: 'nope' }).get()).status).toBe(404)
  })

  test('remembers who resolved an error and when, and it can be reopened', async () => {
    const error = shop().errors({ fingerprint: coupon })
    // The worker hasn't run yet, so there is nowhere to store the status
    const early = await error.patch({ status: 'resolved' })
    expect([early.status, early.error?.value]).toMatchObject([409, { detail: expect.any(String) }])

    await saveIssue(coupon)
    expect((await error.patch({ status: 'resolved' })).status).toBe(204)
    const find = () => db.postgres.query.issue.findFirst({ where: { fingerprint: coupon } })
    const owner = await db.postgres.query.user.findFirst()
    expect(await find()).toMatchObject({
      status: 'resolved',
      resolvedBy: owner!.id,
      resolvedAt: expect.any(Date),
    })
    expect((await error.get()).data?.group.status).toBe('resolved')

    await error.patch({ status: 'open' })
    expect(await find()).toMatchObject({ status: 'open', resolvedBy: null, resolvedAt: null })
  })

  test('names the suspected deploy and its previous version', async () => {
    const common = { projectId, service: 'orders', environment: 'production', source: 'detected' as const }
    const [, suspect] = await db.postgres
      .insert(schema.deployment)
      .values([
        { ...common, version: '1.0.0', deployedAt: new Date(NOW - 600 * MINUTE) },
        { ...common, version: '1.1.0', deployedAt: new Date(NOW - 70 * MINUTE) },
      ])
      .returning()
    await saveIssue(stock, { suspectDeploymentId: suspect!.id, reopenedAt: new Date(NOW - 60 * MINUTE) })
    const { data } = await shop().errors({ fingerprint: stock }).get()
    expect(data?.group).toMatchObject({
      reopenedAt: NOW - 60 * MINUTE,
      suspectDeploy: { version: '1.1.0', previousVersion: '1.0.0' },
    })
  })
})

describe('route', () => {
  test('a route counts every call, and its trend has gaps where there were no requests', async () => {
    await succeed(15, 300)
    const listed = async (list: RouteGroup) =>
      (await shop().routes.get({ query: { range: '6h', list } })).data!
    const { routes, counts } = await listed('routes')
    const [gateway] = routes
    const [orders] = (await listed('internal')).routes
    expect(counts).toEqual({ routes: 1, internal: 1, healthChecks: 0 })
    expect(gateway).toMatchObject({ method: 'GET', path: '/orders', framework: 'express', count: 4 })
    expect(orders).toMatchObject({
      framework: 'nestjs',
      count: 3,
      errorRate: 1,
      layers: { p50: { request: 80 } },
    })
    // Without the bar that is still running
    expect(gateway!.trend).toHaveLength(35)
    expect(gateway!.trend).toContain(null)
    expect(Math.max(...gateway!.trend.map(Number))).toBeCloseTo(300, -1)

    const detail = await shop()
      .routes({ route: gateway!.id })
      .get({ query: { range: '6h' } })
    expect(detail.data?.route).toEqual({ ...gateway!, healthCheck: false })
    expect(detail.data?.slowest.map((trace) => trace.duration)).toEqual([300, 100, 100, 100])
    expect(detail.data?.failed.map((trace) => trace.ts)).toEqual(
      [5, 60, 90].map((minutesAgo) => NOW - minutesAgo * MINUTE - 100),
    )
  })

  test('a route that only other services call is told apart, unless its service is selected', async () => {
    const servicesIn = async (query: { list?: RouteGroup; service?: string }) => {
      const { data } = await shop().routes.get({ query: { range: '6h', ...query } })
      return data!.routes.map(({ service }) => service)
    }
    expect(await servicesIn({})).toEqual(['gateway'])
    expect(await servicesIn({ list: 'internal' })).toEqual(['orders'])
    expect(await servicesIn({ service: 'orders' })).toEqual(['orders'])
    expect(await servicesIn({ list: 'internal', service: 'orders' })).toEqual([])
  })

  test('a filter changes the numbers, the chart and the routes in the same way', async () => {
    const countsOf = async (filter: RequestFilter) => {
      const query = { range: '6h' as const, ...filter }
      const [traffic, routes] = await Promise.all([
        shop().traffic.get({ query }),
        shop().routes.get({ query }),
      ])
      const charted = traffic.data!.buckets.flatMap(({ answers }) => Object.values(answers))
      return {
        total: traffic.data!.stats.count,
        charted: charted.reduce((sum, n) => sum + n, 0),
        gateway: routes.data!.routes.find((route) => route.service === 'gateway')?.count ?? 0,
      }
    }
    expect(await countsOf({})).toEqual({ total: 4, charted: 4, gateway: 4 })
    expect(await countsOf({ status: 'error' })).toEqual({ total: 3, charted: 3, gateway: 3 })
    expect(await countsOf({ q: '/orders' })).toEqual({ total: 4, charted: 4, gateway: 4 })
    expect(await countsOf({ q: '/nothing' })).toEqual({ total: 0, charted: 0, gateway: 0 })
  })

  test('a route that went quiet still opens, and one that never existed gives a 404', async () => {
    const quiet = await storeTrace(db.clickhouse, projectId, [
      requestSpan({ startMs: NOW - 20 * 60 * MINUTE, attributes: { 'http.route': '/reports' } }),
    ])
    const { id } = quiet.requests[0]!.route
    const { data } = await shop()
      .routes({ route: id })
      .get({ query: { range: '1h' } })
    expect(data).toMatchObject({
      route: { path: '/reports', count: 0, p95: null, errorRate: null },
      slowest: [],
      failed: [],
    })
    expect((await shop().routes({ route: 'nope' }).get({ query: {} })).status).toBe(404)
  })
})

test('project summaries use the same numbers as the overview and errors pages', async () => {
  const other = (await createTestProject(db.postgres, 'Quiet')).project
  await succeed(5, 40, other.id)
  // Telemetry of a deleted project
  await fail('list', { minutesAgo: 5, project: crypto.randomUUID() })
  const { fingerprint } = (await db.postgres.query.issue.findFirst({ where: { title: 'TypeError' } }))!
  await shop().errors({ fingerprint }).patch({ status: 'ignored' })

  const { data } = await api()
    .organizations({ organization: other.organizationId })
    .summaries.get({ query: { range: '6h' } })
  const [overview, errors] = await Promise.all([
    shop().overview.get({ query: { range: '6h' } }),
    shop().errors.get({ query: {} }),
  ])
  expect(data?.map((summary) => summary.slug).sort()).toEqual(['quiet', 'shop'])
  const summary = data!.find(({ slug }) => slug === 'shop')!
  expect(summary.stats).toEqual(overview.data!.stats)
  expect(summary.trend).toHaveLength(35)
  expect(summary.openErrors).toBe(1)
  expect(errors.data?.filter((group) => group.status === 'open')).toHaveLength(1)
  expect(data!.find(({ slug }) => slug === 'quiet')).toMatchObject({ openErrors: 0, stats: { count: 1 } })
})

test('an error with several fingerprints is one on every page, with everything that any of them has', async () => {
  const zones = ['Mars/Olympus', 'Moon/Base', 'Asia/Nowhere']
  const openErrors = async () => (await openErrorCounts(db, [projectId]))(projectId, undefined)
  const openBefore = await openErrors()
  const traces = []
  for (const [i, zone] of zones.entries())
    traces.push(await fail('toZone', { minutesAgo: 30 - i * 10, message: `Unknown time zone ${zone}` }))
  const [oldest, middle, latest] = traces.map(({ exceptions }) => exceptions[0]!.fingerprint)
  await saveIssue(oldest!, { others: [middle!, latest!], firstSeenAt: new Date(NOW - 3000 * MINUTE) })

  expect(await openErrors()).toBe(openBefore + 1)
  const { data: list } = await shop().errors.get({ query: {} })
  expect(list?.filter(({ message }) => message.startsWith('Unknown time zone'))).toMatchObject([
    {
      fingerprint: oldest,
      message: 'Unknown time zone Asia/Nowhere',
      count: 3,
      firstSeen: NOW - 3000 * MINUTE,
      lastSeen: NOW - 10 * MINUTE,
    },
  ])
  // A link to any of them, such as the one in an old message, opens the same page
  const { data: detail } = await shop().errors({ fingerprint: middle! }).get()
  expect(detail).toMatchObject({
    group: { fingerprint: oldest, count: 3 },
    learned: true,
    rawMessages: zones.toReversed().map((zone) => `Unknown time zone ${zone}`),
    occurrences: { count: 3 },
    requests: { total: 3, failed: 3 },
  })
  expect(detail?.traces).toHaveLength(3)

  expect((await shop().errors({ fingerprint: latest! }).patch({ status: 'ignored' })).status).toBe(204)
  expect((await shop().errors({ fingerprint: oldest! }).get()).data?.group.status).toBe('ignored')
  expect(await openErrors()).toBe(openBefore)
})

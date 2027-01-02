import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { type RoutesQuery, RoutesQuerySchema } from '@vittas/contracts'
import type { Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject, requestSpan, storeTraces } from '@vittas/testing'
import { namedRoutes, routeNamesIn } from './catalog'
import { deployDetailOf } from './deploys'
import { listRoutes } from './routes'

const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>
let project: Awaited<ReturnType<typeof createTestProject>>['project']

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

beforeEach(async () => {
  project = (await createTestProject(db.postgres)).project
})

interface Calls {
  method?: string
  path: string
  count: number
  durationMs?: number
  failed?: boolean
}

/** Requests that all entered through the same service */
const calls = ({ method = 'GET', path, count, durationMs = 10, failed = false }: Calls) =>
  Array.from({ length: count }, (_, i): [Span] => [
    requestSpan({
      startMs: NOW - 60_000 - i,
      durationMs,
      failed,
      attributes: { 'http.request.method': method, 'http.route': path },
    }),
  ])

const store = (traces: [Span, ...Span[]][]) => storeTraces(db.clickhouse, project.id, traces)

/** An app that puts IDs in the names of its routes, so that it has one for each customer */
const customers = (count: number) =>
  Array.from({ length: count }, (_, i) => calls({ path: `/customers/${i}`, count: 1 })).flat()

const list = async (query: Partial<RoutesQuery> = {}, limit?: number) => {
  const answer = await listRoutes(
    db.clickhouse,
    project,
    RoutesQuerySchema.parse({ range: '1h', ...query }),
    limit,
  )
  return { ...answer, paths: answer.routes.map(({ path }) => path) }
}

test('an app with very many routes gets the first 100, and how many there are', async () => {
  await store(customers(150))
  const { routes, counts } = await list()
  expect(routes).toHaveLength(100)
  expect(counts).toEqual({ routes: 150, internal: 0, healthChecks: 0 })
})

test('the number that sorts the routes also decides which ones are listed', async () => {
  await store([
    ...customers(5),
    ...calls({ path: '/orders', count: 9 }),
    ...calls({ path: '/reports', count: 2, durationMs: 900 }),
  ])
  expect((await list({}, 2)).paths).toEqual(['/orders', '/reports'])
  expect((await list({ sort: 'p95' }, 1)).paths).toEqual(['/reports'])
  expect((await list({ sort: 'count', order: 'asc' }, 1)).paths[0]).toStartWith('/customers/')
})

test('search reaches the routes that are not listed', async () => {
  await store([...customers(5), ...calls({ path: '/orders', count: 9 })])
  expect((await list({}, 1)).paths).toEqual(['/orders'])
  expect(await list({ q: 'customers/3' }, 1)).toMatchObject({
    paths: ['/customers/3'],
    counts: { routes: 1 },
  })
})

test('each list has its own first routes, so that one never pushes another out', async () => {
  const gateway = requestSpan({ service: 'gateway', attributes: { 'http.route': '/buy' } })
  const inner = requestSpan({
    service: 'stock',
    traceId: gateway.traceId,
    parentSpanId: gateway.spanId,
    hasRemoteParent: true,
    attributes: { 'http.route': '/reserve' },
  })
  await store([...calls({ path: '/health', count: 20 }), [gateway, inner]])
  const counts = { routes: 1, internal: 1, healthChecks: 1 }
  expect(await list({}, 1)).toMatchObject({ paths: ['/buy'], counts })
  expect(await list({ list: 'internal' }, 1)).toMatchObject({ paths: ['/reserve'], counts })
  expect(await list({ list: 'healthChecks' }, 1)).toMatchObject({ paths: ['/health'], counts })
})

test('the names of routes are found by any words in them, the most called ones first', async () => {
  await store([
    ...customers(60),
    ...calls({ path: '/orders', count: 3 }),
    ...calls({ path: '/orders/:id', count: 5 }),
    ...calls({ method: 'POST', path: '/orders', count: 1 }),
  ])
  const found = async (q: string) =>
    (await routeNamesIn(db.clickhouse, project.id, { q })).map(({ method, path }) => `${method} ${path}`)
  expect(await found('')).toHaveLength(50)
  expect(await found('ORDERS')).toEqual(['GET /orders/:id', 'GET /orders', 'POST /orders'])
  expect(await found('  orders post ')).toEqual(['POST /orders'])
  expect(await found('customers/59')).toEqual(['GET /customers/59'])
  expect(await found('%')).toEqual([])
})

test('a route is named by its ID only in its own project', async () => {
  await store(calls({ path: '/orders', count: 1 }))
  const [route] = await routeNamesIn(db.clickhouse, project.id, { q: '' })
  expect(await namedRoutes(db.clickhouse, project.id, [route!.id])).toEqual([route!])
  const other = (await createTestProject(db.postgres)).project
  expect(await namedRoutes(db.clickhouse, other.id, [route!.id])).toEqual([])
})

test('a deploy shows first what it made worse, and says how many routes are left out', async () => {
  const before = calls({ path: '/orders', count: 30 }).map(([span]): [Span] => [
    { ...span, startMs: span.startMs - 1_200_000, serviceVersion: '0.9.0' },
  ])
  await store([
    ...before,
    ...calls({ path: '/orders', count: 30, failed: true }),
    ...calls({ path: '/login', count: 60 }),
    ...customers(119),
  ])
  const [deploy] = await db.postgres
    .insert(schema.deployment)
    .values({
      projectId: project.id,
      service: 'shop',
      environment: 'production',
      source: 'reported',
      version: '1.0.0',
      deployedAt: new Date(NOW - 600_000),
    })
    .returning({ id: schema.deployment.id })
  const detail = await deployDetailOf(db, project, deploy!.id)
  expect(detail!.routes).toHaveLength(100)
  expect(detail!.routes[0]).toMatchObject({ path: '/orders', verdict: 'errors' })
  expect(detail!.hidden).toBe(21)
})

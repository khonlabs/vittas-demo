import { afterAll, beforeAll, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import type { Evidence, RouteCompare } from '@vittas/contracts'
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
import type { App } from './app'
import { createTestApp, signUp } from './test-app'

/* Deploys, what got worse after them, and issues, tested through the API with real databases */

const MINUTE = 60_000
const NOW = Date.now()
const DEPLOYED = 60

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let cookie = ''
let projectId: string
let organization: string
let deployId: string
let routeId: string
let errorFingerprint: string

const shop = () => treaty(app, { headers: { cookie }, parseDate: false }).api.projects({ project: 'shop' })

/** `count` requests between `from` and `to` minutes ago */
const traffic = (count: number, from: number, to: number, span: Partial<Span>) =>
  storeTraces(
    db.clickhouse,
    projectId,
    Array.from({ length: count }, (_, i) => [
      requestSpan({ ...span, startMs: NOW - (from + ((to - from) * i) / count) * MINUTE }),
    ]),
  )

/** The database adds up in the order in which its threads finish, and another order gives other last digits */
const rounded = (routes: RouteCompare[]): RouteCompare[] =>
  JSON.parse(JSON.stringify(routes), (_, value) =>
    typeof value === 'number' ? Number(value.toPrecision(9)) : value,
  )

type NewIssue = Partial<typeof schema.issue.$inferInsert>

/** An issue the worker has already saved */
async function saved(issue: NewIssue) {
  const [row] = await db.postgres
    .insert(schema.issue)
    .values({
      projectId,
      kind: 'latency_regression',
      fingerprint: crypto.randomUUID(),
      title: 'GET /orders got slower',
      service: 'shop',
      environment: 'production',
      routeId,
      evidence: [],
      suspectDeploymentId: deployId,
      firstSeenAt: new Date(NOW - DEPLOYED * MINUTE),
      lastSeenAt: new Date(NOW),
      ...issue,
    })
    .returning({ id: schema.issue.id })
  return row!.id
}

beforeAll(async () => {
  db = await createTestDatabases()
  app = createTestApp(db)
  cookie = await signUp(app)
  const { project } = await createTestProject(db.postgres, 'Shop')
  projectId = project.id
  organization = project.organizationId
  const [first] = await traffic(30, 110, DEPLOYED, { durationMs: 50, serviceVersion: '1.0.0' })
  routeId = first!.requests[0]!.route.id
  await traffic(30, DEPLOYED - 5, 1, { durationMs: 200, serviceVersion: '1.1.0' })
  const [failed] = await traffic(1, 1, 0, {
    failed: true,
    serviceVersion: '1.1.0',
    exceptions: [exceptionIn('pay')],
  })
  errorFingerprint = failed!.exceptions[0]!.fingerprint
  const [old, deploy] = await db.postgres
    .insert(schema.deployment)
    .values(
      [
        { version: '1.0.0', minutesAgo: 110 },
        { version: '1.1.0', minutesAgo: DEPLOYED },
      ].map(({ version, minutesAgo }) => ({
        projectId,
        service: 'shop',
        environment: 'production',
        source: 'detected' as const,
        version,
        deployedAt: new Date(NOW - minutesAgo * MINUTE),
      })),
    )
    .returning({ id: schema.deployment.id })
  expect(old).toBeDefined()
  deployId = deploy!.id
})
afterAll(() => db.drop())

test('a deploy tells which routes got slower and by how much, and which errors started after it', async () => {
  const exception: Evidence = {
    id: 'E1',
    type: 'exception',
    traceId: 'a'.repeat(32),
    fingerprint: errorFingerprint,
    exceptionType: 'TypeError',
    message: 'boom',
    thrownIn: 'pay',
    count: null,
    stack: [],
  }
  // Another wording of the same error, which is counted with it
  const [other] = await traffic(2, 2, 0, {
    serviceVersion: '1.1.0',
    exceptions: [exceptionIn('refund')],
  })
  await storeErrorIssue(db.postgres, {
    projectId,
    fingerprint: errorFingerprint,
    others: [other!.exceptions[0]!.fingerprint],
    evidence: [exception],
    suspectDeploymentId: deployId,
  })

  const { data: detail } = await shop().deploys({ deploy: deployId }).get()
  expect(detail).toMatchObject({
    deploy: { version: '1.1.0', previousVersion: '1.0.0' },
    windowMinutes: 120,
    routes: [{ routeId, verdict: 'slower', before: { count: 30, p95: 50 }, after: { count: 33 } }],
    newErrors: [{ fingerprint: errorFingerprint, type: 'TypeError', count: 3 }],
  })
  // Percentiles are exact within 1%
  const p95 = detail!.routes[0]!.after.p95!
  expect(p95).toBeGreaterThan(198)
  expect(p95).toBeLessThan(202)
  const { data: compared } = await shop().deploys.compared.get({ query: {} })
  expect(compared).toMatchObject({ total: 1, days: 7, deploys: [{ deploy: { id: deployId } }] })
  expect(rounded(compared!.deploys[0]!.routes)).toEqual(rounded(detail!.routes))
  expect((await shop().deploys.get({ query: {} })).data).toEqual([detail!.deploy])
  expect((await shop().deploys.get({ query: { service: 'other' } })).data).toEqual([])
  expect((await shop().deploys({ deploy: crypto.randomUUID() }).get()).status).toBe(404)
})

test('the overview names the routes that a deploy made worse until that is over or resolved', async () => {
  const insights = async (query = {}) => {
    const { data } = await shop().situation.get({ query })
    return data?.kind === 'regressed' ? data.insights : []
  }
  expect(await insights()).toEqual([])

  const span: Evidence = {
    id: 'E1',
    type: 'span',
    traceId: 'b'.repeat(32),
    spanId: 'c'.repeat(16),
    label: 'x',
    durationMs: 1,
  }
  const lastSeenAt = new Date(NOW - 3 * 60 * MINUTE)
  const id = await saved({ evidence: [span], lastSeenAt })
  const [found, ...others] = await insights()
  expect(others).toEqual([])
  expect(found).toMatchObject({
    deploy: { id: deployId },
    route: { routeId, verdict: 'slower' },
    sampleTraceId: span.traceId,
  })
  // The issue has the numbers of when it began, so this says which time its own are about
  expect(found!.measured.from).toBeGreaterThan(found!.deploy.ts)
  expect(found!.measured.to).toBeGreaterThan(found!.measured.from)
  expect(await insights({ service: 'other' })).toEqual([])

  const { data: summaries } = await treaty(app, { headers: { cookie } })
    .api.organizations({ organization })
    .summaries.get({ query: { range: '6h' } })
  expect(summaries).toMatchObject([
    { slug: 'shop', situation: { kind: 'regressed', insights: [{ route: { routeId } }] } },
  ])

  await shop().issues({ issue: id }).patch({ status: 'resolved' })
  expect(await insights()).toEqual([])
})

test('issues of every kind are in one list, their status can change, and it shows who resolved them', async () => {
  const id = await saved({ kind: 'repeated_query', suspectDeploymentId: null })
  const { data: list } = await shop().issues.get({ query: {} })
  expect(list?.items.map((issue) => issue.kind).sort()).toEqual(['error', 'repeated_query'])
  const { data: resolved } = await shop().issues.get({ query: { view: 'resolved' } })
  expect(resolved?.items.map((issue) => issue.kind)).toEqual(['latency_regression'])
  expect(list?.items.find((issue) => issue.kind === 'error')?.suspectDeploy).toMatchObject({
    version: '1.1.0',
  })

  expect((await shop().issues({ issue: id }).patch({ status: 'resolved' })).status).toBe(204)
  const row = await db.postgres.query.issue.findFirst({ where: { id } })
  const owner = await db.postgres.query.user.findFirst()
  expect(row).toMatchObject({ resolvedAt: expect.any(Date), resolvedBy: owner!.id })

  await shop().issues({ issue: id }).patch({ status: 'open' })
  expect((await shop().issues({ issue: id }).get()).data).toMatchObject({
    status: 'open',
    suspectDeploy: null,
  })
})

test('issues of another project cannot be opened or changed', async () => {
  const other = (await createTestProject(db.postgres, 'Other')).project.id
  const id = await saved({ projectId: other, suspectDeploymentId: null })
  expect((await shop().issues({ issue: id }).get()).status).toBe(404)
  expect((await shop().issues({ issue: id }).patch({ status: 'resolved' })).status).toBe(404)
})

test('a busy week compares only the latest deploys, but says how many there were', async () => {
  const { project } = await createTestProject(db.postgres, 'Busy')
  await db.postgres.insert(schema.deployment).values(
    Array.from({ length: 30 }, (_, i) => ({
      projectId: project.id,
      service: 'shop',
      environment: i % 2 ? 'staging' : 'production',
      source: 'reported' as const,
      version: `1.${i}.0`,
      // The oldest two are from more than a week ago
      deployedAt: new Date(NOW - (29.5 - i) * 6 * 60 * MINUTE),
    })),
  )
  const api = treaty(app, { headers: { cookie } }).api.projects
  const { data } = await api({ project: 'busy' }).deploys.compared.get({ query: {} })
  expect(data).toMatchObject({ total: 28, days: 7 })
  expect(data?.deploys.map(({ deploy }) => deploy.version)).toEqual(
    Array.from({ length: 20 }, (_, i) => `1.${29 - i}.0`),
  )
})

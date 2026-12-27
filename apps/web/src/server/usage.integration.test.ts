import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import type { UsageLimit, UsageNotice } from '@vitthas/contracts'
import { DAY_MS, dayOf, monthOf, monthRange } from '@vitthas/core'
import { schema } from '@vitthas/postgres'
import { createLogger } from '@vitthas/runtime'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  requestSpan,
  storeTrace,
  storeUsage,
  TEST_SECRET,
} from '@vitthas/testing'
import { type App, createApp } from './app'
import { createAuth } from './auth'

/* One organization that stores data and a stranger in another one, asking for the usage of a month. */

const PASSWORD = 'correct-horse-battery'
const GB = 1_000_000_000
const TODAY = dayOf(Date.now())
const THIS_MONTH = monthOf(TODAY)
/** The last day of the previous month */
const LAST_MONTH_DAY = dayOf(monthRange(THIS_MONTH).from - 1)

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let owner = ''
let team: string
let project: { id: string; slug: string }
/** A destination of the organization */
let room: string

async function post(path: string, body: unknown, cookie = '') {
  const response = await app.fetch(
    new Request(`http://localhost/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify(body),
    }),
  )
  return response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
}
const api = (cookie = owner) => treaty(app, { headers: { cookie }, parseDate: false }).api
const addWebhook = async (name: string) =>
  (await api()
    .organizations({ organization: team })
    .destinations.post({ kind: 'webhook', name, target: 'https://example.com/hook' }))!.data!
const usage = (cookie = owner, organization = team) => api(cookie).organizations({ organization }).usage
const read = async (month?: string) => (await usage().get({ query: { month } })).data!
const usageOfProject = (slug: string, month?: string, cookie = owner) =>
  api(cookie).projects({ project: slug }).usage.get({ query: { month } })

const limitOf = (patch: Partial<UsageLimit> = {}): UsageLimit => ({
  limitBytes: 10 * GB,
  percents: [80, 100],
  destinations: [room],
  ...patch,
})

/** Someone who joined the organization through an invite. */
async function join(email: string) {
  const { data } = await api()
    .organizations({ organization: team })
    .invitations.post({ email, role: 'member' })
  return post(`/invitations/${data!.token}/accept`, { name: 'Mali', password: PASSWORD })
}

beforeAll(async () => {
  db = await createTestDatabases()
  app = createApp({
    ...db,
    auth: createAuth(db.postgres, { secret: TEST_SECRET }),
    log: createLogger('test'),
    ingestEndpoint: () => '',
  })
  owner = await post('/setup', {
    name: 'Tak',
    email: 'tak@example.com',
    password: PASSWORD,
    organization: 'Team',
  })
  team = (await api().organizations.get()).data![0]!.id
  room = (await addWebhook('#ops')).id
})
beforeEach(async () => {
  await db.postgres.delete(schema.project)
  await usage().limit.delete()
  project = (await createTestProject(db.postgres, 'Shop')).project
})
afterAll(() => db.drop())

test('an organization that stored nothing has a month without data instead of an error', async () => {
  await db.postgres.delete(schema.project)
  const empty = await read()
  expect(empty).toMatchObject({
    month: THIS_MONTH,
    since: null,
    services: [],
    routes: [],
    noRoute: { records: 0, bytes: 0 },
    months: [{ month: THIS_MONTH, records: 0, bytes: 0 }],
    estimatedBytes: null,
    limitBytes: null,
  })
  expect(empty.days.length).toBeGreaterThanOrEqual(28)
})

test('one failed request with a query shows up in the day, the service and the route it belongs to', async () => {
  const request = requestSpan({ failed: true, exceptions: [exceptionIn('checkout')] })
  const query = requestSpan({
    traceId: request.traceId,
    parentSpanId: request.spanId,
    kind: 'client',
    layer: 'db',
  })
  await storeTrace(db.clickhouse, project.id, [request, query])
  const { since, days, services, routes, noRoute, months } = await read()
  const counted = {
    request: { records: 1 },
    span: { records: 2 },
    error: { records: 1 },
    job: { records: 0, bytes: 0 },
  }
  expect(since).toBe(TODAY)
  expect(days.find(({ day }) => day === TODAY)!.kinds).toMatchObject(counted)
  expect(services).toMatchObject([{ project: project.slug, service: 'shop', kinds: counted }])
  expect(routes).toMatchObject([
    { project: project.slug, service: 'shop', method: 'GET', path: '/orders', calls: 1, records: 4 },
  ])
  expect(noRoute).toEqual({ records: 0, bytes: 0 })
  expect(months).toEqual([{ month: THIS_MONTH, records: 4, bytes: routes[0]!.bytes }])
})

test('each month has its own numbers, and the list of months has the ones in between', async () => {
  const route = { route_id: 'r1', method: 'GET', route: '/orders' }
  await storeUsage(db.clickhouse, project.id, [
    { day: '2026-01-31', bytes: 5 },
    { day: '2026-03-01', bytes: 70, ...route },
    { day: '2026-03-31', bytes: 30 },
  ])
  const march = await read('2026-03')
  expect(march).toMatchObject({ month: '2026-03', since: '2026-01-31', estimatedBytes: null })
  expect(march.days).toHaveLength(31)
  expect([march.days[0]!.kinds.span.bytes, march.days.at(-1)!.kinds.span.bytes]).toEqual([70, 30])
  expect(march.routes).toMatchObject([{ id: 'r1', bytes: 70 }])
  expect(march.noRoute.bytes).toBe(30)
  expect(march.months.slice(0, 3)).toEqual([
    { month: '2026-01', records: 1, bytes: 5 },
    { month: '2026-02', records: 0, bytes: 0 },
    { month: '2026-03', records: 2, bytes: 100 },
  ])
  expect((await usage().get({ query: { month: '2026-13' } })).status).toBe(422)
})

test('the same service name in two projects stays apart, and the largest route comes first', async () => {
  const { project: second } = await createTestProject(db.postgres, 'Blog')
  const route = (id: string) => ({ day: TODAY, route_id: id, method: 'GET', route: `/${id}` })
  await storeUsage(db.clickhouse, project.id, [{ ...route('small'), bytes: 10 }])
  await storeUsage(db.clickhouse, second.id, [{ ...route('large'), bytes: 90 }])
  const { services, routes } = await read()
  expect(Object.fromEntries(services.map((row) => [row.project, row.kinds.span.bytes]))).toEqual({
    [second.slug]: 90,
    [project.slug]: 10,
  })
  expect(routes.map((row) => [row.project, row.path])).toEqual([
    [second.slug, '/large'],
    [project.slug, '/small'],
  ])
})

test('the usage of one project leaves out the others, and says how much they stored that month', async () => {
  const { project: second } = await createTestProject(db.postgres, 'Blog')
  const route = { route_id: 'r1', method: 'GET', route: '/orders' }
  await storeUsage(db.clickhouse, project.id, [
    { day: '2026-02-10', bytes: 10, ...route },
    { day: '2026-03-10', bytes: 20 },
  ])
  await storeUsage(db.clickhouse, second.id, [
    { day: '2026-01-10', bytes: 500 },
    { day: '2026-02-10', bytes: 90, ...route },
  ])
  const { data: february } = await usageOfProject(project.slug, '2026-02')
  expect(february).toMatchObject({
    since: '2026-02-10',
    services: [{ project: project.slug, kinds: { span: { records: 1, bytes: 10 } } }],
    routes: [{ project: project.slug, id: 'r1', bytes: 10 }],
    noRoute: { bytes: 0 },
    otherProjectsBytes: 90,
  })
  expect(february!.months.slice(0, 2)).toEqual([
    { month: '2026-02', records: 1, bytes: 10 },
    { month: '2026-03', records: 1, bytes: 20 },
  ])
  expect((await usageOfProject(project.slug, '2026-03')).data?.otherProjectsBytes).toBe(0)
})

test('members see the usage of a project, and outsiders get the same answer as for one that does not exist', async () => {
  const somchai = await join('somchai@example.com')
  expect((await usageOfProject(project.slug, undefined, somchai)).data?.since).toBeNull()
  const { data: other } = await api(somchai).organizations.post({ name: 'Elsewhere' })
  const { data: hidden } = await api(somchai)
    .organizations({ organization: other!.id })
    .projects.post({ name: 'Hidden' })
  expect((await usageOfProject(hidden!.slug, undefined, somchai)).status).toBe(200)
  expect((await usageOfProject(hidden!.slug)).status).toBe(404)
})

test('the current month has an estimate once there is a full day to go by', async () => {
  await storeUsage(
    db.clickhouse,
    project.id,
    [1, 2, 3].map((daysAgo) => ({ day: dayOf(Date.now() - daysAgo * DAY_MS), bytes: GB })),
  )
  const { estimatedBytes, months } = await read()
  expect(estimatedBytes!).toBeGreaterThanOrEqual(months.at(-1)!.bytes)
  expect((await read(monthOf(LAST_MONTH_DAY))).estimatedBytes).toBeNull()
})

test('members see the usage and the limit but only admins change it, and other organizations see nothing', async () => {
  const mali = await join('mali@example.com')
  expect((await usage().limit.put(limitOf())).status).toBe(204)
  expect((await usage(mali).get({ query: {} })).data?.limitBytes).toBe(10 * GB)
  expect((await usage(mali).limit.get()).status).toBe(403)
  expect((await usage(mali).limit.put(limitOf())).status).toBe(403)
  expect((await usage(mali).limit.delete()).status).toBe(403)

  const { data: other } = await api(mali).organizations.post({ name: 'Other' })
  expect((await usage(owner, other!.id).get({ query: {} })).status).toBe(404)
  expect((await usage(owner, other!.id).limit.get()).status).toBe(404)
  await storeUsage(db.clickhouse, project.id, [{ day: TODAY, bytes: 7 }])
  expect((await usage(mali, other!.id).get({ query: {} })).data?.since).toBeNull()
})

test('a limit is read back as saved, and a limit without messages needs no destination', async () => {
  expect((await usage().limit.get()).data).toEqual({ limit: null, delivery: null })
  await usage().limit.put(limitOf())
  expect((await usage().limit.get()).data?.limit).toEqual(limitOf())
  const quiet: UsageLimit = { limitBytes: GB, percents: [], destinations: [] }
  await usage().limit.put(quiet)
  expect((await usage().limit.get()).data?.limit).toEqual(quiet)
  for (const invalid of [{ percents: [] }, { destinations: ['nowhere'] }, { limitBytes: 0 }])
    expect((await usage().limit.put(limitOf(invalid))).status).toBe(422)
  expect((await usage().limit.put(limitOf({ destinations: [crypto.randomUUID()] }))).status).toBe(409)
})

/** A message about 10 GB, on its way to the webhook. */
async function tell(percent: 80 | 100, status: 'pending' | 'sent') {
  const [notice] = await db.postgres
    .insert(schema.usageNotice)
    .values({
      organizationId: team,
      month: THIS_MONTH,
      limitBytes: 10 * GB,
      percent,
      notice: {} as UsageNotice,
    })
    .returning()
  await db.postgres.insert(schema.delivery).values({
    usageNoticeId: notice!.id,
    destinationId: room,
    status,
    ...(status === 'sent' ? { sentAt: new Date() } : { lastError: 'The destination answered HTTP 500' }),
  })
}

test('changing the limit drops messages about the old one that still wait, but keeps what was sent', async () => {
  await usage().limit.put(limitOf())
  await tell(80, 'sent')
  await tell(100, 'pending')
  const { delivery } = (await usage().limit.get()).data!
  expect(delivery).toMatchObject({ percent: 100, sentAt: null, problems: [{ to: '#ops' }] })
  await usage().limit.put(limitOf({ percents: [100] }))
  expect(await db.postgres.$count(schema.usageNotice)).toBe(2)
  await usage().limit.put(limitOf({ limitBytes: 20 * GB }))
  expect(await db.postgres.query.usageNotice.findMany()).toMatchObject([{ percent: 80 }])
  expect((await usage().limit.get()).data?.delivery).toBeNull()
})

test('a message that still waits is dropped when its destination is taken away from the limit', async () => {
  const { id: other } = await addWebhook('#other')
  await usage().limit.put(limitOf())
  await tell(80, 'pending')
  await usage().limit.put(limitOf({ destinations: [other] }))
  expect(await db.postgres.$count(schema.delivery)).toBe(0)
  const organization = api().organizations({ organization: team })
  const refused = await organization.destinations({ destination: other }).delete()
  expect(refused.error?.value).toMatchObject({
    detail: expect.stringContaining('The monthly limit only sends'),
  })
})

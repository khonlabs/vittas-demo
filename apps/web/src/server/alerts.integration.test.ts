import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import {
  type AlertCondition,
  type AlertInput,
  type AlertNotice,
  type DestinationInput,
  EmailSetting,
  type IssueCondition,
  type TrafficCondition,
} from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject, requestSpan, storeTraces } from '@vittas/testing'
import { eq, ne } from 'drizzle-orm'
import type { App } from './app'
import { CLIENT_ADDRESS_HEADER } from './client-address'
import { createTestApp, signUp } from './test-app'

const MINUTE = 60_000
const THIS_MINUTE = Math.floor(Date.now() / MINUTE) * MINUTE

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let cookie = ''
let project: { id: string; slug: string; organizationId: string }
let team: string
/** The destination of the rules in these tests, and one that everyone has from the start */
let room: string
let everyone: string

const received: { text: string }[] = []
const receiver = Bun.serve({
  port: 0,
  async fetch(request) {
    received.push((await request.json()) as { text: string })
    return new Response(null, { status: new URL(request.url).pathname === '/broken' ? 500 : 204 })
  },
})

const api = (to = app, headers = {}) => treaty(to, { headers: { cookie, ...headers }, parseDate: false }).api
const alerts = (slug = project.slug) => api().projects({ project: slug }).alerts
const destinations = (to = app, headers = {}) =>
  api(to, headers).organizations({ organization: team }).destinations
const webhook = (name: string, path = name.slice(1)): DestinationInput => ({
  kind: 'webhook',
  name,
  target: `${receiver.url.href}${path}`,
})

type Traffic = {
  from: number
  to: number
  durationMs?: number
  failed?: boolean
  perMinute?: number
  path?: string
}

/** Steady requests from `from` minutes ago until `to` minutes ago. */
function traffic({ from, to, durationMs = 50, failed = false, perMinute = 10, path = '/orders' }: Traffic) {
  const startMs = (i: number) => THIS_MINUTE - from * MINUTE + (i * MINUTE) / perMinute
  const attributes = { 'http.route': path }
  return storeTraces(
    db.clickhouse,
    project.id,
    Array.from({ length: (from - to) * perMinute }, (_, i) => [
      requestSpan({ startMs: startMs(i), durationMs, failed, attributes }),
    ]),
  )
}

const P95: TrafficCondition = {
  metric: 'p95',
  environment: null,
  routeId: null,
  threshold: 300,
  windowMinutes: 15,
}
const inputOf = (patch: Partial<AlertInput> = {}): AlertInput => ({
  name: 'Too slow',
  condition: P95,
  allProjects: false,
  destinations: [room],
  ...patch,
})

beforeAll(async () => {
  db = await createTestDatabases()
  app = createTestApp(db)
  cookie = await signUp(app)
  team = (await api().organizations.get()).data![0]!.id
  everyone = (await destinations().get()).data!.destinations[0]!.id
})
beforeEach(async () => {
  await db.postgres.delete(schema.alertRule)
  await db.postgres.delete(schema.destination).where(ne(schema.destination.kind, 'everyone'))
  project = (await createTestProject(db.postgres, 'Shop')).project
  room = (await destinations().post(webhook('#backend'))).data!.id
})
afterAll(async () => {
  await receiver.stop(true)
  await db.drop()
})

test('trying a rule on past data gives the number and times of its alerts without creating it', async () => {
  await traffic({ from: 200, to: 120 })
  await traffic({ from: 120, to: 110, durationMs: 900 })
  await traffic({ from: 110, to: 60 })
  await traffic({ from: 60, to: 50, durationMs: 600 })
  await traffic({ from: 50, to: 0 })

  const { data } = await alerts().preview.post(P95)
  expect(data).toMatchObject({ condition: P95, current: { verdict: 'below' } })
  const [latest, first, ...others] = data!.incidents
  expect(others).toEqual([])
  // In the first slow minute, 10 of 150 requests can still be chance
  expect(first!.start).toBe(THIS_MINUTE - 119 * MINUTE)
  expect(first!.peak).toBeGreaterThan(800)
  // The last slow request leaves the 15 minute window 15 minutes later
  expect(first!.end).toBe(THIS_MINUTE - 96 * MINUTE)
  expect(latest!.start).toBe(THIS_MINUTE - 59 * MINUTE)

  const higher = await alerts().preview.post({ ...P95, threshold: 700 })
  expect(higher.data!.incidents).toHaveLength(1)
  expect((await alerts().get()).data).toEqual([])
})

test('a rule for all routes counts like the overview, and a rule for one route counts only that route', async () => {
  await traffic({ from: 10, to: 0, durationMs: 100 })
  const [slow] = await traffic({ from: 10, to: 0, durationMs: 800, failed: true, path: '/reports' })
  const { id: routeId } = slow!.requests[0]!.route
  const errorRate: TrafficCondition = { ...P95, metric: 'errorRate', threshold: 5 }
  const current = async (condition: AlertCondition) =>
    (await alerts().preview.post(condition)).data!.current!.value
  expect(await current(errorRate)).toBeCloseTo(50, 0)
  expect(await current({ ...errorRate, routeId })).toBe(100)
  expect(await current({ ...P95, routeId })).toBeCloseTo(800, 0)
})

test('the page, the list of routes and an alert show the same p95, and it is true when almost 5% time out', async () => {
  const durations = Array.from({ length: 2000 }, (_, i) => (i % 1000 < 49 ? 10_000 : 40 + (i % 100)))
  // They end before the minute that a rule still waits for, because its last traces can be on their way
  await storeTraces(
    db.clickhouse,
    project.id,
    durations.map((durationMs, i) => [
      requestSpan({ startMs: THIS_MINUTE - 12 * MINUTE + i * 300, durationMs }),
    ]),
  )
  const query = { range: '1h', environment: undefined } as const
  const shop = api().projects({ project: project.slug })
  const [overview, routes, { data: preview }] = await Promise.all([
    shop.overview.get({ query }),
    shop.routes.get({ query }),
    alerts().preview.post(P95),
  ])
  const seen = [overview.data!.stats.p95, routes.data!.routes[0]!.p95, preview!.current!.value]
  expect(new Set(seen).size).toBe(1)
  const exact = durations.toSorted((a, b) => a - b)[2000 * 0.95]!
  expect(Math.abs(seen[0]! / exact - 1)).toBeLessThan(0.01)
})

test('a value that a few requests can reach by chance is shown with its requests, and alerts nobody', async () => {
  expect((await alerts().preview.post(P95)).data).toMatchObject({ current: null, incidents: [] })
  await traffic({ from: 12, to: 2, perMinute: 1 })
  await traffic({ from: 5, to: 4, perMinute: 1, durationMs: 900 })
  const { data } = await alerts().preview.post(P95)
  expect(data).toMatchObject({
    current: { verdict: 'unsure', counted: { requests: 11, affected: 1 } },
    incidents: [],
  })
  expect(data!.current!.value).toBeGreaterThan(300)
})

const NEW_ISSUES: IssueCondition = {
  metric: 'newIssue',
  environment: 'production',
  routeId: null,
  kinds: ['error', 'latency_regression'],
}

const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE)

async function saveIssue(title: string, values: Partial<typeof schema.issue.$inferInsert> = {}) {
  const [saved] = await db.postgres
    .insert(schema.issue)
    .values({
      projectId: project.id,
      kind: 'error',
      fingerprint: title,
      title,
      service: 'shop',
      environment: 'production',
      evidence: [],
      firstSeenAt: ago(30),
      lastSeenAt: ago(1),
      ...values,
    })
    .returning()
  return saved!
}

test('trying a rule about new issues gives the ones of the last 24 hours that it is about, newest first', async () => {
  const longAgo = ago(3 * 24 * 60)
  await saveIssue('Broken')
  await saveIssue('Slower', { kind: 'latency_regression', firstSeenAt: ago(400) })
  await saveIssue('Came back', { firstSeenAt: longAgo, reopenedAt: ago(60) })
  await saveIssue('Old', { firstSeenAt: longAgo })
  await saveIssue('Loop', { kind: 'repeated_query' })
  await saveIssue('Elsewhere', { environment: 'staging' })
  const { data } = await alerts().preview.post(NEW_ISSUES)
  expect(data!.issues.map(({ title }) => title)).toEqual(['Broken', 'Came back', 'Slower'])
  expect(data!.series).toHaveLength(24)
  expect(data!.series.reduce((sum, { value }) => sum + value!, 0)).toBe(3)
  expect(data).toMatchObject({ condition: NEW_ISSUES, current: null, incidents: [] })
})

test('a rule about new issues lists what it told, and forgets what it has not told yet once it is turned off', async () => {
  await alerts().post(inputOf({ condition: NEW_ISSUES }))
  const { id: ruleId } = (await alerts().get()).data![0]!
  const [told, waiting] = [await saveIssue('Told'), await saveIssue('Waiting')]
  const [notice] = await db.postgres
    .insert(schema.alertNotice)
    .values({ ruleId, projectId: project.id, event: 'newIssues', notice: {} as AlertNotice })
    .returning()
  await db.postgres.insert(schema.alertIssue).values([
    { ruleId, issueId: told.id, noticeId: notice!.id },
    { ruleId, issueId: waiting.id },
  ])
  const [rule] = (await alerts().get()).data!
  expect(rule).toMatchObject({ firing: false, current: null, delivery: { event: 'newIssues' } })
  expect(rule!.issues.map(({ title }) => title)).toEqual(['Told'])
  // The chart is about everything that happened, like the one of a level
  expect(rule!.series.reduce((sum, { value }) => sum + value!, 0)).toBe(2)

  expect((await alerts()({ alert: ruleId }).patch({ enabled: false })).status).toBe(204)
  const left = await db.postgres.select().from(schema.alertIssue)
  expect(left.map(({ issueId }) => issueId)).toEqual([told.id])
})

/** An open incident of a rule, whose first message did not reach any destination yet. */
async function breakIn(ruleId: string, projectId = project.id) {
  const [incident] = await db.postgres
    .insert(schema.alertIncident)
    .values({ ruleId, projectId, startedAt: new Date(THIS_MINUTE - 5 * MINUTE), peakValue: 512 })
    .returning()
  const [notice] = await db.postgres
    .insert(schema.alertNotice)
    .values({ ruleId, projectId, incidentId: incident!.id, event: 'firing', notice: {} as AlertNotice })
    .returning()
  const chosen = await db.postgres.query.alertRuleDestination.findMany({ where: { ruleId } })
  await db.postgres.insert(schema.delivery).values(
    chosen.map(({ destinationId }) => ({
      destinationId,
      alertNoticeId: notice!.id,
      attempts: 8,
      nextAttemptAt: new Date(THIS_MINUTE + 30 * MINUTE),
      lastError: 'The destination answered HTTP 500',
    })),
  )
}

/** A rule that is firing in the current project. */
async function firingRule(patch?: Partial<AlertInput>) {
  await alerts().post(inputOf(patch))
  const { id } = (await alerts().get()).data![0]!
  await breakIn(id)
  const watchingSince = async () =>
    (await db.postgres.query.alertRule.findFirst({ where: { id } }))!.watchingSince
  return { id, watchingSince }
}
const problem = { to: '#backend', error: 'The destination answered HTTP 500' }

test('a rule can be created, turned off and deleted, and turning it off ends its incident and drops unsent messages', async () => {
  const { id } = await firingRule()
  expect((await alerts().firing.get()).data).toEqual({ count: 1 })
  expect((await alerts().get()).data).toMatchObject([
    {
      name: 'Too slow',
      condition: P95,
      allProjects: false,
      destinations: [{ id: room, kind: 'webhook', name: '#backend' }],
      enabled: true,
      firing: true,
      incidents: [{ start: THIS_MINUTE - 5 * MINUTE, end: null, peak: 512, address: null }],
      delivery: { event: 'firing', sentAt: null, problems: [problem] },
      undelivered: null,
    },
  ])

  // A rule of another project can't be changed through this one
  const other = (await createTestProject(db.postgres, 'Other')).project.slug
  expect((await alerts(other)({ alert: id }).patch({ enabled: false })).status).toBe(404)
  expect((await alerts(other)({ alert: id }).put(inputOf())).status).toBe(404)
  expect((await alerts(other)({ alert: id }).delete()).status).toBe(404)

  expect((await alerts()({ alert: id }).patch({ enabled: false })).status).toBe(204)
  expect((await alerts().firing.get()).data).toEqual({ count: 0 })
  expect((await alerts().get()).data![0]).toMatchObject({
    enabled: false,
    firing: false,
    delivery: { problems: [] },
  })
  expect((await alerts()({ alert: id }).delete()).status).toBe(204)
  expect((await alerts().get()).data).toEqual([])
})

test('a message that was given up stays visible with the reason, also after a newer one arrived', async () => {
  const { id } = await firingRule()
  const refused = 'The destination refused the message (HTTP 400).'
  await db.postgres.update(schema.delivery).set({ status: 'failed', lastError: refused })
  expect((await alerts().get()).data).toMatchObject([
    { delivery: { event: 'firing', problems: [{ to: '#backend', error: refused, nextAttemptAt: null }] } },
  ])

  const fired = await db.postgres.query.alertNotice.findFirst({ where: { ruleId: id } })
  const { incidentId, projectId, createdAt } = fired!
  const firedAt = createdAt.getTime()
  const [recovered] = await db.postgres
    .insert(schema.alertNotice)
    .values({
      ruleId: id,
      projectId,
      incidentId,
      event: 'recovered',
      notice: {} as AlertNotice,
      createdAt: new Date(firedAt + MINUTE),
    })
    .returning()
  await db.postgres.insert(schema.delivery).values({
    destinationId: room,
    alertNoticeId: recovered!.id,
    status: 'sent',
    attempts: 1,
    sentAt: new Date(firedAt + MINUTE),
  })
  expect((await alerts().get()).data).toMatchObject([
    {
      delivery: { event: 'recovered', sentAt: firedAt + MINUTE, problems: [] },
      undelivered: { event: 'firing', at: firedAt, problems: [{ to: '#backend', error: refused }] },
    },
  ])

  // One problem with the place, although both messages have it
  await db.postgres.update(schema.delivery).set({ status: 'failed', lastError: refused })
  expect((await alerts().get()).data).toMatchObject([
    { delivery: { event: 'recovered', problems: [{ error: refused }] }, undelivered: null },
  ])
})

test('a rule for all projects is seen and changed from each of them, and says how it does in that one', async () => {
  const { id } = await firingRule({ allProjects: true })
  const other = (await createTestProject(db.postgres, 'Other')).project
  const sample = (await createTestProject(db.postgres, 'Sample')).project
  await db.postgres.update(schema.project).set({ sample: 'ready' }).where(eq(schema.project.id, sample.id))

  expect((await alerts().get()).data).toMatchObject([{ id, allProjects: true, firing: true }])
  expect((await alerts(other.slug).get()).data).toMatchObject([{ id, firing: false, incidents: [] }])
  expect((await alerts(other.slug).firing.get()).data).toEqual({ count: 0 })
  expect((await alerts(sample.slug).get()).data).toEqual([])

  expect((await alerts(other.slug)({ alert: id }).patch({ enabled: false })).status).toBe(204)
  expect((await alerts().get()).data).toMatchObject([{ enabled: false, firing: false }])

  // Keeping it for one project takes it away from the others
  expect((await alerts(other.slug)({ alert: id }).put(inputOf())).status).toBe(204)
  expect((await alerts().get()).data).toEqual([])
  expect((await alerts(other.slug).get()).data).toMatchObject([{ id, allProjects: false }])

  const oneRoute = inputOf({ allProjects: true, condition: { ...P95, routeId: 'r1' } })
  expect((await alerts().post(oneRoute)).status).toBe(422)
})

test('changing the name and destinations keeps the incident open, and only drops messages for a place that was taken away', async () => {
  const second = (await destinations().post(webhook('#ops'))).data!.id
  const { id, watchingSince } = await firingRule({ destinations: [room, second] })
  const before = await watchingSince()
  const changed = inputOf({ name: 'New name', destinations: [room, everyone] })
  expect((await alerts()({ alert: id }).put(changed)).status).toBe(204)
  expect((await alerts().get()).data).toMatchObject([
    {
      name: 'New name',
      firing: true,
      destinations: [{ kind: 'everyone', name: 'Everyone in Team' }, { name: '#backend' }],
      delivery: { problems: [problem] },
    },
  ])
  expect(await watchingSince()).toEqual(before)
})

test('changing the limit starts watching over and ends the old incident and its messages', async () => {
  const { id, watchingSince } = await firingRule()
  const before = await watchingSince()
  expect((await alerts()({ alert: id }).put(inputOf({ condition: { ...P95, threshold: 900 } }))).status).toBe(
    204,
  )
  expect((await alerts().get()).data![0]).toMatchObject({
    condition: { threshold: 900 },
    firing: false,
    delivery: { problems: [] },
  })
  expect((await watchingSince()).getTime()).toBeGreaterThan(before.getTime())
})

test('a new address for a destination counts for every rule that uses it, and waiting messages go there right away', async () => {
  await firingRule()
  const fixed: DestinationInput = { kind: 'webhook', name: '#alerts', target: 'https://example.com/fixed' }
  expect((await destinations()({ destination: room }).put(fixed)).status).toBe(204)
  const [rule] = (await alerts().get()).data!
  expect(rule).toMatchObject({
    firing: true,
    destinations: [{ name: '#alerts' }],
    delivery: { problems: [] },
  })
  const [waiting] = await db.postgres.select().from(schema.delivery)
  expect(waiting).toMatchObject({ status: 'pending', attempts: 0 })
  expect(waiting!.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now())
})

test('a destination can only be deleted while everything that sends there has another one', async () => {
  const second = (await destinations().post({ kind: 'email', name: '', target: 'ops@example.com' })).data!
  expect(second).toMatchObject({ kind: 'email', name: 'ops@example.com' })
  await alerts().post(inputOf({ destinations: [room, second.id] }))
  await alerts().post(inputOf({ name: 'Failing', allProjects: true }))
  expect((await destinations().get()).data).toMatchObject({
    canEmail: false,
    people: { total: 1, reached: 1 },
    destinations: [
      { id: everyone, kind: 'everyone', target: null, rules: [] },
      {
        id: room,
        target: `${receiver.url.href}backend`,
        rules: [
          { name: 'Too slow', project: 'Shop' },
          { name: 'Failing', project: null },
        ],
      },
      { id: second.id, target: 'ops@example.com', rules: [{ name: 'Too slow' }], usageLimit: false },
    ],
  })

  const refused = await destinations()({ destination: room }).delete()
  expect(refused.error).toMatchObject({
    status: 409,
    value: { detail: 'The rule "Failing" only sends here. Give it another destination first.' },
  })
  expect((await destinations()({ destination: second.id }).delete()).status).toBe(204)
  expect((await destinations()({ destination: everyone }).delete()).status).toBe(404)
  expect((await alerts().get()).data!.map((rule) => rule.destinations)).toMatchObject([
    [{ id: room }],
    [{ id: room }],
  ])
})

test('a rule needs a destination of its own organization', async () => {
  expect((await alerts().post(inputOf({ destinations: [] }))).status).toBe(422)
  const { data: other } = await api().organizations.post({ name: 'Other team' })
  const theirs = await api().organizations({ organization: other!.id }).destinations.get()
  const foreign = theirs.data!.destinations[0]!
  expect(foreign.name).toBe('Everyone in Other team')
  for (const destination of [foreign.id, crypto.randomUUID()])
    expect((await alerts().post(inputOf({ destinations: [room, destination] }))).status).toBe(409)
  expect((await destinations()({ destination: foreign.id }).test.post()).status).toBe(404)
  expect((await alerts().get()).data).toEqual([])
})

test('when an alert for everyone fails, it says who did not get it', async () => {
  await alerts().post(inputOf({ destinations: [everyone] }))
  const [rule] = (await alerts().get()).data!
  await breakIn(rule!.id)
  const people = await db.postgres
    .insert(schema.user)
    .values(['a', 'b', 'c'].map((name) => ({ name, email: `${name}@example.com` })))
    .returning()
  const [first] = await db.postgres.select().from(schema.delivery)
  const of = ({ id: userId }: { id: string }, lastError: string | null) => ({
    destinationId: everyone,
    alertNoticeId: first!.alertNoticeId,
    userId,
    lastError,
  })
  const [a, b, c] = people as [(typeof people)[0], (typeof people)[0], (typeof people)[0]]
  await db.postgres.delete(schema.delivery)
  await db.postgres
    .insert(schema.delivery)
    .values([of(a, 'Full'), of(b, 'No answer'), of(c, 'No answer'), { ...of(a, null), sentAt: new Date(5) }])
  const { delivery } = (await alerts().get()).data![0]!
  expect(delivery!.sentAt).toBe(5)
  expect(delivery!.problems.map(({ to, error }) => [to, error])).toEqual([
    ['a@example.com', 'Full'],
    ['2 people', 'No answer'],
  ])
  await db.postgres.delete(schema.user).where(ne(schema.user.email, 'dev@example.com'))
})

test('a rule that is saved while its project moves goes along or is refused, so no old team keeps hearing about the project', async () => {
  const { data: buyer } = await api().organizations.post({ name: 'Buyer' })
  const save = async (slug: string, round: number) => {
    if (round % 2) return alerts(slug).post(inputOf())
    // A rule for all projects becomes one for this project
    await alerts(slug).post(inputOf({ allProjects: true }))
    const [{ id } = { id: '' }] = (await alerts(slug).get()).data!
    return alerts(slug)({ alert: id }).put(inputOf())
  }
  for (let round = 0; round < 12; round++) {
    const { id, slug } = (await createTestProject(db.postgres, 'Sold')).project
    const [saved, moved] = await Promise.all([
      save(slug, round),
      api().projects({ project: slug }).move.post({ organizationId: buyer!.id }),
    ])
    // The project is not theirs any more, or the destination is not of its new organization
    expect([204, 404, 409]).toContain(saved.status)
    expect(moved.status).toBe(204)
    const rules = await db.postgres.query.alertRule.findMany({ where: { projectId: id } })
    expect(rules.map((rule) => rule.organizationId)).toEqual(rules.map(() => buyer!.id))
    await db.postgres.delete(schema.alertRule)
  }
})

test('an organization has every address once, however it is written', async () => {
  const email = (target: string) => ({ kind: 'email', name: '', target }) as const
  const { data: ops } = await destinations().post(email('Ops@Example.com'))
  expect(ops!.name).toBe('ops@example.com')
  expect((await destinations().post(email('OPS@example.com'))).status).toBe(409)
  expect((await destinations().post(webhook('#other', 'backend'))).status).toBe(409)
  const { data: other } = await destinations().post(email('other@example.com'))
  expect((await destinations()({ destination: other!.id }).put(email('ops@example.com'))).status).toBe(409)
  expect((await destinations()({ destination: ops!.id }).put(email('ops@example.com'))).status).toBe(204)
  const atOnce = await Promise.all([1, 2, 3].map(() => destinations().post(email('new@example.com'))))
  expect(atOnce.map(({ status }) => status).toSorted((a, b) => a - b)).toEqual([200, 409, 409])
})

test('nobody can use the test to fill the inbox of a stranger', async () => {
  received.length = 0
  // Another app, because it counts by itself
  const own = createTestApp(db)
  const answers = await Promise.all(
    Array.from({ length: 12 }, (_, n) =>
      // Each one from another address, which has a limit of its own
      destinations(own, { [CLIENT_ADDRESS_HEADER]: `203.0.113.${n + 1}` }).test.post(webhook('#stranger')),
    ),
  )
  expect(received).toHaveLength(10)
  const refused = answers.find(({ status }) => status === 429)!
  expect(refused.error?.value).toMatchObject({ detail: expect.stringMatching(/in (1 hour|5\d minutes)\.$/) })
  expect(new Headers(refused.headers).get('retry-after')).toMatch(/^3[0-6]\d\d$/)
})

test('a destination must be http or https with a name, and an email must be valid', async () => {
  for (const target of ['ftp://example.com', 'javascript:alert(1)', 'example.com'])
    expect((await destinations().post({ ...webhook('#x'), target })).status).toBe(422)
  expect((await destinations().post(webhook(' '))).status).toBe(422)
  expect((await destinations().post({ kind: 'email', name: '', target: 'dev' })).status).toBe(422)
})

test('a test message reaches the real destination, or says why it could not be sent', async () => {
  received.length = 0
  expect((await destinations().test.post(webhook('#x'))).status).toBe(204)
  expect(received.at(-1)!.text).toStartWith('Test: ')
  expect((await destinations()({ destination: room }).test.post()).status).toBe(204)
  expect(received).toHaveLength(2)
  const broken = await destinations().test.post(webhook('#x', 'broken'))
  expect(broken.error).toMatchObject({ status: 422, value: { detail: 'The destination answered HTTP 500' } })
  const mail = await destinations()({ destination: everyone }).test.post()
  expect(mail.error?.value).toMatchObject({ detail: expect.stringContaining('email') })
})

test('a test for everyone only goes to the person who sends it', async () => {
  await db.settings.save(EmailSetting, {
    provider: 'custom',
    url: `${receiver.url.href}mail`,
    headers: [],
    body: '{"to":"{{to}}","text":"{{text}}"}',
    from: 'alerts@example.com',
  })
  received.length = 0
  expect((await destinations()({ destination: everyone }).test.post()).status).toBe(204)
  expect(received).toEqual([
    { to: 'dev@example.com', text: expect.stringContaining('This goes to everyone in Team.') },
  ] as never)
  await db.settings.remove(EmailSetting)
})

test('only the operator sees and changes email settings, and the password is never returned or used with another server', async () => {
  const email = () => api().settings.email
  const input = {
    provider: 'smtp' as const,
    host: '127.0.0.1',
    port: 1,
    username: 'dev',
    password: 'secret',
    from: 'alerts@example.com',
  }
  const visible = { ...input, password: '' }
  expect((await email().get()).data).toEqual({ saved: null })
  const canEmail = async () => (await destinations().get()).data!.canEmail
  expect(await canEmail()).toBe(false)
  expect((await email().put(visible)).status).toBe(422)
  expect((await email().put(input)).data).toEqual(visible)

  expect((await email().get()).data).toEqual({ saved: visible })
  expect(await canEmail()).toBe(true)
  expect((await email().put({ ...visible, port: 2 })).status).toBe(200)
  expect(await db.settings.read(EmailSetting)).toMatchObject({ port: 2, password: 'secret' })
  const moved = await email().test.post({ ...visible, host: 'evil.example.com' })
  expect(moved.error?.value).toMatchObject({ detail: expect.stringContaining('password') })
  const unreachable = await email().test.post(visible)
  expect(unreachable.error?.value).toMatchObject({ detail: expect.stringContaining("Couldn't reach") })

  await db.postgres.update(schema.user).set({ isOperator: false })
  expect((await email().get()).status).toBe(403)
  expect((await email().delete()).status).toBe(403)
  await db.postgres.update(schema.user).set({ isOperator: true })
  expect((await email().delete()).status).toBe(204)
  expect((await email().get()).data).toEqual({ saved: null })
})

test('the key of an email service is never returned, and never goes to another service', async () => {
  const email = () => api().settings.email
  const from = 'alerts@example.com'
  const resend = { provider: 'resend' as const, apiKey: 're_secret', from }
  expect((await email().put(resend)).data).toEqual({ ...resend, apiKey: '' })
  expect((await email().put({ ...resend, apiKey: '', from: 'other@example.com' })).status).toBe(200)
  expect(await db.settings.read(EmailSetting)).toEqual({ ...resend, from: 'other@example.com' })
  expect((await email().put({ provider: 'brevo', apiKey: '', from })).error?.value).toMatchObject({
    detail: expect.stringContaining('API key'),
  })

  const custom = {
    provider: 'custom' as const,
    url: `${receiver.url.href}send`,
    headers: [{ name: 'X-Key', value: 'secret' }],
    body: '{"to":"{{to}}"}',
    from,
  }
  const visible = { ...custom, headers: [{ name: 'X-Key', value: '' }] }
  expect((await email().put(custom)).data).toEqual(visible)
  expect((await email().get()).data).toEqual({ saved: visible })
  expect((await email().test.post(visible)).status).toBe(204)
  const moved = await email().test.post({ ...visible, url: 'https://evil.example.com/send' })
  expect(moved.error?.value).toMatchObject({ detail: expect.stringContaining('X-Key') })
  await email().delete()
})

test('the chart of a rule about uptime shows an outage of one minute, as the list of incidents does', async () => {
  const [check] = await db.postgres
    .insert(schema.uptimeCheck)
    .values({ projectId: project.id, url: 'https://shop.example.com', intervalMinutes: 1 })
    .returning()
  // Not a multiple of five apart, so a chart with a point every five minutes can't have both
  const outages = [22, 33]
  // The first failed check could be the restart of an app, so an outage starts with the second one
  const failed = outages.flatMap((ago) => [ago + 1, ago])
  await db.postgres.insert(schema.uptimeResult).values(
    Array.from({ length: 60 }, (_, ago) => ({
      checkId: check!.id,
      checkedAt: new Date(THIS_MINUTE - ago * MINUTE),
      up: !failed.includes(ago),
    })),
  )
  const { data } = await alerts().preview.post({ metric: 'down' })
  const down = data!.series.filter(({ value }) => value === 1).map(({ ts }) => ts)
  expect(down.toReversed()).toEqual(outages.map((ago) => THIS_MINUTE - ago * MINUTE))
  expect(data!.incidents.map(({ start }) => start)).toEqual(down.toReversed())
})

test('trying a rule about uptime counts every address that was down on its own', async () => {
  const downBetween = async (path: string, from: number, to: number) => {
    const [check] = await db.postgres
      .insert(schema.uptimeCheck)
      .values({ projectId: project.id, url: `https://shop.example.com${path}`, intervalMinutes: 5 })
      .returning()
    await db.postgres.insert(schema.uptimeResult).values(
      Array.from({ length: 25 }, (_, i) => 120 - i * 5).map((ago) => ({
        checkId: check!.id,
        checkedAt: new Date(THIS_MINUTE - ago * MINUTE),
        // An outage starts with the second failed check
        up: ago > from + 5 || ago <= to,
      })),
    )
  }
  const down: AlertCondition = { metric: 'down' }
  expect((await alerts().preview.post(down)).data).toMatchObject({ current: null, incidents: [] })
  await downBetween('/api', 60, 30)
  await downBetween('/shop', 40, 0)
  await downBetween('/admin', 5, -1)

  const { data } = await alerts().preview.post(down)
  expect(data!.current).toEqual({ value: 1, verdict: 'above' })
  expect(data!.incidents).toEqual([
    { start: THIS_MINUTE - 5 * MINUTE, end: null, peak: 1 },
    { start: THIS_MINUTE - 40 * MINUTE, end: null, peak: 1 },
    { start: THIS_MINUTE - 60 * MINUTE, end: THIS_MINUTE - 30 * MINUTE, peak: 1 },
  ])
  // Both are down at the same time for a while
  expect(Math.max(...data!.series.map(({ value }) => value ?? 0))).toBe(2)
})

test('two addresses that are down since the same minute are told apart', async () => {
  const addresses = ['https://two.example.com/api', 'https://two.example.com/shop']
  const { project: shop } = await createTestProject(db.postgres, 'Two addresses')
  const checks = await db.postgres
    .insert(schema.uptimeCheck)
    .values(addresses.map((url) => ({ projectId: shop.id, url, intervalMinutes: 1 as const })))
    .returning()
  const [rule] = await db.postgres
    .insert(schema.alertRule)
    .values({
      organizationId: shop.organizationId,
      projectId: shop.id,
      name: 'An address is down',
      condition: { metric: 'down' },
    })
    .returning()
  const startedAt = new Date(THIS_MINUTE - 5 * MINUTE)
  await db.postgres.insert(schema.alertIncident).values(
    checks.map(({ id }) => ({
      ruleId: rule!.id,
      projectId: shop.id,
      checkId: id,
      startedAt,
      peakValue: 1,
    })),
  )
  const { data } = await alerts(shop.slug).get()
  expect(new Set(data![0]!.incidents.map(({ address }) => address))).toEqual(new Set(addresses))
})

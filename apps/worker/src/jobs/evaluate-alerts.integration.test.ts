import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, test } from 'bun:test'
import { measureTraffic } from '@vittas/alerts'
import { count } from '@vittas/clickhouse'
import { type AlertWebhook, EmailSetting, type LevelNotice, type TrafficCondition } from '@vittas/contracts'
import { incidentsOf } from '@vittas/core'
import { schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  requestSpan,
  storeErrorIssue,
  storeTraces,
} from '@vittas/testing'
import { and, eq, ne } from 'drizzle-orm'
import type { JobContext } from '../job'
import { testContext } from '../test-context'
import { deliverNotifications } from './deliver-notifications'
import { activeWatches, evaluateAlerts, evaluateWatch } from './evaluate-alerts'

const { alertIncident, alertRule, alertRuleDestination, deployment, destination, organizationMember } = schema

const MINUTE = 60_000
/** The start of the minute when the test began. Times in the tests are minutes from here. */
const START = Math.floor(Date.now() / MINUTE) * MINUTE

const SLOW: TrafficCondition = {
  metric: 'p95',
  environment: null,
  routeId: null,
  threshold: 300,
  windowMinutes: 15,
}
const FAILING: TrafficCondition = { ...SLOW, metric: 'errorRate', threshold: 5 }

type LevelWebhook = Extract<AlertWebhook, LevelNotice>
type Received = { id: string; body: LevelWebhook }
type Mail = { to: string; subject: string; text: string; id: string }

let db: Awaited<ReturnType<typeof createTestDatabases>>
let context: JobContext
let received: Received[]
let mails: Mail[]
let reply: () => Response | Promise<Response>
let project: Awaited<ReturnType<typeof createTestProject>>['project']

const receiver = Bun.serve({
  port: 0,
  async fetch(request) {
    if (new URL(request.url).pathname === '/mail') {
      const mail = (await request.json()) as Mail
      mails.push(mail)
      return new Response(null, { status: mail.to.startsWith('full@') ? 503 : 200 })
    }
    received.push({
      id: request.headers.get('webhook-id')!,
      body: (await request.json()) as LevelWebhook,
    })
    return reply()
  },
})
const titles = () => received.map(({ body }) => body.text.split('\n')[0]!)

beforeAll(async () => {
  db = await createTestDatabases()
  context = testContext(db, { publicUrl: 'https://vittas.example.com' })
})
beforeEach(async () => {
  project = (await createTestProject(db.postgres, 'Shop')).project
  received = []
  mails = []
  reply = () => new Response('ok')
})
afterEach(async () => {
  setSystemTime()
  await db.postgres.delete(alertRule)
  await db.postgres.delete(destination).where(ne(destination.kind, 'everyone'))
  await db.postgres.delete(schema.project)
  await db.postgres.delete(schema.user).where(eq(schema.user.isOperator, false))
})
afterAll(async () => {
  await receiver.stop(true)
  await db.drop()
})

/** When this minute is over and its last requests have arrived */
const after = (minute: number) => setSystemTime(START + (minute + 1) * MINUTE + 15_000)

/** A place that the whole organization shares. Without a path, it is the room that `received` shows. */
async function createWebhook(path = '') {
  const [webhook] = await db.postgres
    .insert(destination)
    .values({
      organizationId: project.organizationId,
      kind: 'webhook',
      name: '#backend',
      target: `${receiver.url.href}${path}`,
    })
    .returning()
  return webhook!.id
}

/** A rule that starts watching at minute 0. It sends to a webhook of its own unless `to` says where. */
async function createRule(values: Partial<typeof alertRule.$inferInsert> = {}, to?: string[]) {
  const [rule] = await db.postgres
    .insert(alertRule)
    .values({
      organizationId: project.organizationId,
      projectId: project.id,
      name: 'Slow checkout',
      condition: SLOW,
      watchingSince: new Date(START),
      ...values,
    })
    .returning()
  const destinations = to ?? [await createWebhook()]
  await db.postgres
    .insert(alertRuleDestination)
    .values(destinations.map((destinationId) => ({ ruleId: rule!.id, destinationId })))
  return rule!
}

/** 10 requests per minute during [from, to) */
const traffic = (
  from: number,
  to: number,
  durationMs: number,
  failed = false,
  projectId = project.id,
  environment = 'production',
) =>
  storeTraces(
    db.clickhouse,
    projectId,
    Array.from({ length: (to - from) * 10 }, (_, i) => [
      requestSpan({ startMs: START + from * MINUTE + i * 6_000, durationMs, failed, environment }),
    ]),
  )

/** Requests within a few seconds of one minute, the first `failed` of them failing */
const requestsIn = (minute: number, { total, failed = 0 }: { total: number; failed?: number }) =>
  storeTraces(
    db.clickhouse,
    project.id,
    Array.from({ length: total }, (_, i) => [
      requestSpan({ startMs: START + minute * MINUTE + 1000 + i * 10, failed: i < failed }),
    ]),
  )

const incidents = () => db.postgres.select().from(alertIncident).orderBy(alertIncident.startedAt)
const deliveries = () => db.postgres.select().from(schema.delivery).orderBy(schema.delivery.createdAt)

async function evaluateAt(minute: number) {
  after(minute)
  await evaluateAlerts.run(context)
}
async function deliverAt(minute: number) {
  after(minute)
  await deliverNotifications.run(context)
}

test('going over the limit alerts once and recovering alerts once more, however often it is evaluated', async () => {
  await createRule()
  await db.postgres.insert(deployment).values(
    ['1.0.0', '1.1.0'].map((version, i) => ({
      projectId: project.id,
      service: 'shop',
      environment: 'production',
      version,
      source: 'detected' as const,
      deployedAt: new Date(START + (i ? 9 : -600) * MINUTE),
    })),
  )
  await traffic(-15, 10, 50)
  await evaluateAt(9)
  expect(await incidents()).toEqual([])

  await traffic(10, 14, 900)
  for (const minute of [13, 13, 14]) await evaluateAt(minute)
  for (const minute of [14, 14]) await deliverAt(minute)
  expect(titles()).toEqual(['Slow checkout: Response time above 300 ms'])
  expect(received[0]!.body).toMatchObject({
    event: 'firing',
    project: { slug: project.slug },
    rule: { route: null, condition: SLOW },
    // In the first slow minute, 10 of 150 requests can still be chance
    incident: { start: START + 11 * MINUTE, end: null },
    // From the first minute of that window until the last one that was evaluated
    traffic: { requests: 170, affected: 40 },
    deploys: [{ service: 'shop', version: '1.1.0' }],
    url: `https://vittas.example.com/requests?project=${project.slug}&environment=all&measure=p95`,
  })

  await traffic(14, 45, 50)
  for (const minute of [27, 35, 36, 44]) await evaluateAt(minute)
  for (const minute of [44, 44]) await deliverAt(minute)
  expect(titles()).toEqual(['Slow checkout: Response time above 300 ms', 'Slow checkout: back to normal'])
  const [incident, ...others] = await incidents()
  expect(others).toEqual([])
  // The last slow minute is 13, so it leaves the 15 minute window at minute 28
  expect(incident!.endedAt).toEqual(new Date(START + 28 * MINUTE))
  expect(await deliveries()).toMatchObject([
    { status: 'sent', attempts: 1 },
    { status: 'sent', attempts: 1 },
  ])
})

test('a message about slow requests has the values that led to it and the routes that were slow', async () => {
  await createRule()
  const search = { 'http.request.method': 'GET', 'http.route': '/search' }
  const health = { 'http.request.method': 'GET', 'http.route': '/health' }
  const slow = (attributes: Record<string, string>) =>
    Array.from({ length: 12 }, (_, i) =>
      requestSpan({ startMs: START + i * 1_000, durationMs: 900, attributes }),
    )
  await traffic(-30, 1, 50)
  await storeTraces(
    db.clickhouse,
    project.id,
    [...slow(search), ...slow(search), ...slow(health)].map((span) => [span]),
  )
  await evaluateAt(0)
  await deliverAt(0)
  const { series, ...counts } = received[0]!.body.traffic!
  // 15 minutes with 10 requests each, and the 24 slow ones
  expect(counts).toMatchObject({
    requests: 174,
    affected: 24,
    routes: [{ name: 'GET /search', service: 'shop', requests: 24, affected: 24, value: 900 }],
  })
  expect(series).toHaveLength(30)
  expect(series.at(-1)).toEqual({ ts: START, value: 900 })
  expect(series.at(-2)!.value).toBe(50)
})

test('a message about failures names the errors behind them, the most frequent first', async () => {
  await createRule({ condition: FAILING })
  const failing = (fn: string, times: number) =>
    Array.from({ length: times }, (_, i) =>
      requestSpan({
        startMs: START + i * 1_000,
        failed: true,
        exceptions: [exceptionIn(fn, `${fn} failed`)],
      }),
    )
  await storeTraces(
    db.clickhouse,
    project.id,
    [...failing('refund', 2), ...failing('checkout', 5)].map((span) => [span]),
  )
  await evaluateAt(0)
  await deliverAt(0)
  expect(received[0]!.body.errors).toMatchObject([
    { title: 'TypeError: checkout failed', route: 'GET /orders', count: 5 },
    { title: 'TypeError: refund failed', count: 2 },
  ])
})

test('an error with several fingerprints is counted as one error', async () => {
  await createRule({ condition: FAILING })
  const functions = Object.entries({ checkout: 5, refund: 4, repay: 3 }).flatMap(([fn, times]) =>
    Array<string>(times).fill(fn),
  )
  await storeTraces(
    db.clickhouse,
    project.id,
    functions.map((fn, i) => [
      requestSpan({ startMs: START + i * 1_000, failed: true, exceptions: [exceptionIn(fn)] }),
    ]),
  )
  const saved = await db.clickhouse.query
    .table('exceptions')
    .where('project_id', 'eq', project.id)
    .select(['fingerprint', count('total')])
    .groupBy('fingerprint')
    .orderBy('total', 'DESC')
    .execute()
  const [checkout, refund, repay] = saved.map(({ fingerprint }) => fingerprint)
  await storeErrorIssue(db.postgres, { projectId: project.id, fingerprint: repay!, others: [refund!] })
  await evaluateAt(0)
  await deliverAt(0)
  expect(received[0]!.body.errors).toMatchObject([
    { fingerprint: repay, count: 7 },
    { fingerprint: checkout, count: 5 },
  ])
})

test('a rule for production hears nothing of staging, and one for staging nothing of production', async () => {
  await createRule({ name: 'Live', condition: { ...SLOW, environment: 'production' } })
  await createRule({ name: 'Tests', condition: { ...SLOW, environment: 'staging' } })
  // So many fast requests in production that the slow ones of staging would go unnoticed among them
  await traffic(-15, 5, 50)
  await traffic(3, 5, 900, false, project.id, 'staging')
  await evaluateAt(4)
  await deliverAt(4)
  expect(titles()).toEqual(['Tests: Response time above 300 ms'])
  expect(received[0]!.body).toMatchObject({
    rule: { condition: { environment: 'staging' } },
    traffic: { requests: 20, affected: 20 },
    url: `https://vittas.example.com/requests?project=${project.slug}&environment=staging&measure=p95`,
  })
})

test('two failed requests among 31 alert nobody, because that can be chance', async () => {
  await createRule({ condition: FAILING })
  await requestsIn(-7, { total: 1, failed: 1 })
  await requestsIn(-3, { total: 29 })
  await requestsIn(0, { total: 1, failed: 1 })
  await evaluateAt(0)
  expect(await incidents()).toEqual([])
})

test('an app with a request every few minutes alerts once all of them fail', async () => {
  await createRule({ condition: FAILING })
  for (const minute of [0, 4, 8, 12, 16]) await requestsIn(minute, { total: 1, failed: 1 })
  await evaluateAt(4)
  expect(await incidents()).toEqual([])
  await evaluateAt(8)
  await deliverAt(8)
  expect(received[0]!.body.text).toContain('Highest 100%. 3 of 3 requests failed.')
  for (const minute of [12, 16]) await evaluateAt(minute)
  expect(await incidents()).toHaveLength(1)
})

test('a minute is judged once it is over, so the worker alerts about what a preview of the same time counts', async () => {
  await createRule({ condition: FAILING })
  // The requests that fail come first in the minute, and the many that don't come after the worker has looked
  await requestsIn(0, { total: 8, failed: 8 })
  setSystemTime(START + 20_000)
  await evaluateAlerts.run(context)
  await requestsIn(0, { total: 200 })
  for (const minute of [0, 1]) await evaluateAt(minute)

  await requestsIn(10, { total: 60, failed: 60 })
  for (const minute of [10, 11]) await evaluateAt(minute)
  const previewed = incidentsOf(
    await measureTraffic(db, project, FAILING, { from: START, to: START + 11 * MINUTE, stepMinutes: 1 }),
  )
  expect(previewed).toEqual([{ start: START + 10 * MINUTE, end: null, peak: expect.closeTo(25.4, 1) }])
  expect(await incidents()).toMatchObject([
    { startedAt: new Date(previewed[0]!.start), endedAt: null, peakValue: previewed[0]!.peak },
  ])
})

test('a new rule alerts about what is happening now, but not about what ended before it was created', async () => {
  await traffic(-60, -55, 900)
  await traffic(-55, 1, 50)
  await createRule({ name: 'Already over' })
  await createRule({ name: 'Happening now', condition: { ...SLOW, threshold: 20 } })
  await evaluateAt(0)
  await deliverAt(0)
  expect(titles()).toEqual(['Happening now: Response time above 20 ms'])
})

test('something that starts and ends while the worker is stopped is still reported, in one message', async () => {
  await createRule({ condition: FAILING })
  await traffic(0, 5, 50, true)
  await traffic(5, 60, 50)
  await evaluateAt(59)
  await deliverAt(59)
  expect(received).toHaveLength(1)
  expect(received[0]!.body).toMatchObject({
    event: 'firing',
    incident: { start: START, end: START + 19 * MINUTE, peak: 100 },
  })
  expect(received[0]!.body.text).toContain('It is back to normal now')
})

test('two workers that catch up at the same time report what they missed once', async () => {
  await createRule({ condition: FAILING })
  await traffic(0, 5, 50, true)
  await traffic(5, 60, 50)
  after(59)
  const watches = await activeWatches(db.postgres)
  await Promise.all([watches, watches].map(([watch]) => evaluateWatch(context, watch!, Date.now())))
  expect(await incidents()).toHaveLength(1)
  expect(await deliveries()).toHaveLength(1)
})

test('when requests stop for so long that the result is unknown, the incident closes without claiming it recovered', async () => {
  await createRule()
  await traffic(0, 5, 900)
  await evaluateAt(4)
  await evaluateAt(120)
  expect(await incidents()).toMatchObject([{ endedAt: null }])
  await evaluateAt(4 + 15 + 181)
  expect(await incidents()).toMatchObject([{ endedAt: expect.any(Date) }])
  expect(await deliveries()).toHaveLength(1)
})

test('when the receiver is down it retries with the same id and body, and sends in the order of events', async () => {
  await createRule()
  await traffic(0, 3, 900)
  await evaluateAt(2)
  reply = () => new Response('down', { status: 503 })
  await deliverAt(2)
  await deliverAt(2)
  expect(received).toHaveLength(1)
  expect(await deliveries()).toMatchObject([
    { status: 'pending', attempts: 1, lastError: 'The destination answered HTTP 503' },
  ])

  await traffic(3, 30, 50)
  await evaluateAt(25)
  // Back to normal, but the first message has not arrived yet
  await deliverAt(25)
  reply = () => new Response('ok')
  await deliverAt(26)
  await deliverAt(26)
  expect(received.map(({ body }) => body.event)).toEqual(['firing', 'firing', 'firing', 'recovered'])
  const [first, second, third] = received
  expect(second).toEqual(first!)
  expect(third).toEqual(first!)
  expect(await deliveries()).toMatchObject([
    { status: 'sent', attempts: 3, lastError: null },
    { status: 'sent', attempts: 1 },
  ])
})

test('the last message says how things are now, also when the receiver was down while they changed', async () => {
  await createRule()
  await traffic(0, 3, 900)
  await traffic(3, 35, 50)
  await traffic(35, 40, 900)
  await evaluateAt(2)
  await deliverAt(2)

  await evaluateAt(25)
  reply = () => new Response('down', { status: 503 })
  for (let minute = 25; minute < 35; minute++) await deliverAt(minute)

  received = []
  reply = () => new Response('ok')
  await evaluateAt(36)
  for (let minute = 36; minute < 42; minute++) await deliverAt(minute)
  expect(received.map(({ body }) => body.event)).toEqual(['recovered', 'firing'])
})

test('a message that is refused for what it says is given up at once, and the next one still arrives', async () => {
  await createRule()
  await traffic(0, 3, 900)
  await evaluateAt(2)
  reply = () => new Response('invalid', { status: 400 })
  await deliverAt(2)
  await traffic(3, 30, 50)
  await evaluateAt(25)
  reply = () => new Response('ok')
  await deliverAt(25)
  expect(received.map(({ body }) => body.event)).toEqual(['firing', 'recovered'])
  expect(await deliveries()).toMatchObject([
    { status: 'failed', attempts: 1, lastError: expect.stringContaining('refused the message (HTTP 400)') },
    { status: 'sent', attempts: 1 },
  ])
})

test('it gives up only after the receiver has refused for hours, and keeps the reason', async () => {
  await createRule()
  await traffic(0, 3, 900)
  await evaluateAt(2)
  reply = () => new Response('gone', { status: 404 })
  const triedAt: number[] = []
  for (let minute = 2; minute < 5 * 60; minute++) {
    const before = received.length
    await deliverAt(minute)
    if (received.length > before) triedAt.push(minute)
  }
  expect(await deliveries()).toMatchObject([
    { status: 'failed', attempts: 30, lastError: 'The destination answered HTTP 404' },
  ])
  expect(triedAt.at(-1)! - triedAt[0]!).toBeGreaterThan(120)
})

test.each([
  ['turned off', { enabled: false }],
  [
    'given a new condition',
    { condition: { ...SLOW, threshold: 2_000 }, watchingSince: new Date(START + 2 * MINUTE) },
  ],
])('a rule that is %s while being evaluated does not alert on the old condition', async (_, change) => {
  const { id } = await createRule()
  await traffic(0, 3, 900)
  after(2)
  const [watch] = await activeWatches(db.postgres)
  await db.postgres.update(alertRule).set(change).where(eq(alertRule.id, id))
  await evaluateWatch(context, watch!, Date.now())
  expect(await incidents()).toEqual([])
})

test('a rule that was changed while it was firing alerts again when the new condition is broken too', async () => {
  const { id } = await createRule()
  await traffic(0, 8, 900)
  await evaluateAt(2)
  // Like the web app, which ends the incident at that very moment and not at the start of a minute
  const now = new Date(START + 3 * MINUTE + 23_225)
  await db.postgres
    .update(alertRule)
    .set({ condition: { ...SLOW, threshold: 600 }, watchingSince: now })
    .where(eq(alertRule.id, id))
  await db.postgres.update(alertIncident).set({ endedAt: now }).where(eq(alertIncident.ruleId, id))
  await evaluateAt(5)
  await deliverAt(5)
  expect(titles()).toEqual([
    'Slow checkout: Response time above 300 ms',
    'Slow checkout: Response time above 600 ms',
  ])
  expect(await incidents()).toMatchObject([{ endedAt: now }, { endedAt: null }])
})

test('a project that moves to another organization while being evaluated no longer alerts the old one', async () => {
  await createRule({ projectId: null })
  await traffic(0, 3, 900)
  after(2)
  const [watch] = await activeWatches(db.postgres)
  const [other] = await db.postgres.insert(schema.organization).values({ name: 'Other' }).returning()
  await db.postgres
    .update(schema.project)
    .set({ organizationId: other!.id })
    .where(eq(schema.project.id, project.id))
  await evaluateWatch(context, watch!, Date.now())
  expect(await incidents()).toEqual([])
})

test('a rule for all projects watches each one on its own, also one created later, but not the sample data', async () => {
  const other = async (name: string) => (await createTestProject(db.postgres, name)).project
  const blog = await other('Blog')
  const sample = await other('Sample')
  await db.postgres.update(schema.project).set({ sample: 'ready' }).where(eq(schema.project.id, sample.id))
  await createRule({ projectId: null, name: 'Slow anywhere' })
  for (const { id } of [blog, sample]) await traffic(0, 3, 900, false, id)
  await traffic(0, 30, 50)
  await evaluateAt(2)

  const later = await other('Later')
  await traffic(3, 6, 900, false, later.id)
  await traffic(3, 30, 50, false, blog.id)
  for (const minute of [5, 24]) await evaluateAt(minute)
  await deliverAt(24)
  // Projects don't wait for each other, so only the order within each one is certain
  const toldAbout = (name: string) =>
    received.filter(({ body }) => body.project.name === name).map(({ body }) => body.event)
  expect(received).toHaveLength(3)
  expect(toldAbout('Blog')).toEqual(['firing', 'recovered'])
  expect(toldAbout('Later')).toEqual(['firing'])
  const saved = await incidents()
  expect(saved.map(({ projectId, endedAt }) => [projectId, endedAt !== null])).toEqual([
    [blog.id, true],
    [later.id, false],
  ])
})

/** People in the organization, each with an own address. The address tells the mail server above what to answer. */
async function createMembers(...names: string[]) {
  const people = await db.postgres
    .insert(schema.user)
    .values(names.map((name) => ({ name, email: `${name}@example.com` })))
    .returning()
  await db.postgres.insert(organizationMember).values(
    people.map(({ id }) => ({
      organizationId: project.organizationId,
      userId: id,
      role: 'member' as const,
    })),
  )
  return people.map(({ id }) => ({
    id,
    is: and(eq(organizationMember.organizationId, project.organizationId), eq(organizationMember.userId, id)),
  }))
}

const everyone = async () =>
  (await db.postgres.query.destination.findFirst({
    where: { organizationId: project.organizationId, kind: 'everyone' },
  }))!.id

const setUpEmail = () =>
  db.settings.save(EmailSetting, {
    provider: 'custom',
    url: `${receiver.url.href}mail`,
    headers: [],
    body: '{"to":"{{to}}","subject":"{{subject}}","text":"{{text}}","id":"{{id}}"}',
    from: 'alerts@example.com',
  })

test('an alert for everyone reaches each member who wants it, and one full mailbox holds nobody else up', async () => {
  await setUpEmail()
  const [, , quiet] = await createMembers('ann', 'full', 'quiet')
  await db.postgres.update(organizationMember).set({ alertEmails: false }).where(quiet!.is)
  await createRule({}, [await everyone(), await createWebhook()])
  await traffic(0, 3, 900)
  await evaluateAt(2)
  for (const minute of [2, 2, 3]) await deliverAt(minute)

  expect(received).toHaveLength(1)
  expect(mails.map(({ to }) => to).toSorted()).toEqual([
    'ann@example.com',
    'full@example.com',
    'full@example.com',
  ])
  const toAnn = mails.find(({ to }) => to.startsWith('ann'))!
  expect(toAnn.subject).toBe('[Shop] Slow checkout: Response time above 300 ms')
  expect(toAnn.text).toEndWith(
    'This goes to everyone in Test. You can turn these emails off in your account.\nhttps://vittas.example.com/account',
  )
  // Each person gets a message of their own, and trying again doesn't change its id
  const [first, second] = mails.filter(({ to }) => to.startsWith('full'))
  expect(second).toEqual(first!)
  expect(first!.id).not.toBe(toAnn.id)
  expect((await deliveries()).map(({ status }) => status).toSorted()).toEqual(['pending', 'sent', 'sent'])
})

test('someone who left or turned the emails off after an alert was found does not get it any more', async () => {
  await setUpEmail()
  const [gone, quiet] = await createMembers('gone', 'quiet', 'ann')
  await createRule({}, [await everyone()])
  await traffic(0, 3, 900)
  await evaluateAt(2)
  await db.postgres.delete(organizationMember).where(gone!.is)
  await db.postgres.update(organizationMember).set({ alertEmails: false }).where(quiet!.is)
  await deliverAt(2)
  expect(mails.map(({ to }) => to)).toEqual(['ann@example.com'])
  expect(await deliveries()).toMatchObject([{ status: 'sent' }])
})

test('a destination that is down does not hold up what the others get', async () => {
  const down = await createWebhook('down')
  await db.postgres.update(destination).set({ target: 'http://127.0.0.1:1/' }).where(eq(destination.id, down))
  await createRule({}, [down, await createWebhook()])
  await traffic(0, 3, 900)
  await evaluateAt(2)
  await deliverAt(2)
  await traffic(3, 30, 50)
  await evaluateAt(25)
  await deliverAt(25)
  expect(received.map(({ body }) => body.event)).toEqual(['firing', 'recovered'])
  const waiting = (await deliveries()).filter(({ destinationId }) => destinationId === down)
  // The closing message is not even tried before the first one is done
  expect(waiting.map(({ status, attempts }) => [status, attempts])).toEqual([
    ['pending', 2],
    ['pending', 0],
  ])
})

test('a webhook next to Vittas gets nothing from an organization that the operator does not own', async () => {
  await createRule({}, [await createWebhook()])
  await traffic(0, 3, 900)
  await evaluateAt(2)
  await db.postgres.update(schema.user).set({ isOperator: false })
  await deliverAt(2)
  await db.postgres.update(schema.user).set({ isOperator: true })
  expect(received).toEqual([])
  expect(await deliveries()).toMatchObject([
    { status: 'pending', lastError: expect.stringContaining('private network') },
  ])
})

/** An address of the project that was checked every minute, from minute 0. */
async function checkedAddress(path: string, results: boolean[]) {
  const [check] = await db.postgres
    .insert(schema.uptimeCheck)
    .values({ projectId: project.id, url: `https://shop.example.com${path}`, intervalMinutes: 1 })
    .returning()
  await db.postgres.insert(schema.uptimeResult).values(
    results.map((up, minute) => ({
      checkId: check!.id,
      checkedAt: new Date(START + minute * MINUTE + 5_000),
      up,
      statusCode: up ? 200 : 503,
    })),
  )
  return check!
}
const DOWN = { name: 'Site', condition: { metric: 'down' } } as const

test('every address that is down alerts on its own, once when it goes down and once when it is up again', async () => {
  await createRule(DOWN)
  const up = (minutes: number) => Array.from({ length: minutes }, () => true)
  await checkedAddress('/api', [...up(2), false, false, false, ...up(20)])
  await checkedAddress('/shop', [...up(4), ...Array.from({ length: 21 }, () => false)])
  await checkedAddress('/fine', up(25))

  // The latest check counts at once, also in a minute that is still running
  for (const minute of [0, 2, 4, 8, 10]) {
    await evaluateAt(minute)
    await deliverAt(minute)
  }
  expect(titles()).toEqual([
    'Site: shop.example.com/api is down',
    'Site: shop.example.com/shop is down',
    'Site: shop.example.com/api is up again',
  ])
  expect(received[0]!.body.text).toContain('HTTP 503, since')
  expect(received[0]!.body.address).toEqual({
    url: 'https://shop.example.com/api',
    reason: 'HTTP 503',
    checks: [true, true, false, false].map((up, minute) => ({ ts: START + minute * MINUTE + 5_000, up })),
  })
  expect((await incidents()).map(({ endedAt }) => endedAt?.getTime() ?? null)).toEqual([
    START + 5 * MINUTE,
    null,
  ])
})

test('one failed check of an address, such as the restart of an app, tells nobody', async () => {
  await createRule(DOWN)
  await checkedAddress('/api', [true, false, true, true])
  for (const minute of [0, 1, 2, 3]) await evaluateAt(minute)
  expect(await incidents()).toEqual([])
  expect(await deliveries()).toEqual([])
})

test('an address that is deleted while it is down takes its incident and waiting messages along', async () => {
  await createRule(DOWN)
  const check = await checkedAddress('/api', [false, false])
  await evaluateAt(1)
  expect(await deliveries()).toHaveLength(1)
  await db.postgres.delete(schema.uptimeCheck).where(eq(schema.uptimeCheck.id, check.id))
  expect(await incidents()).toEqual([])
  expect(await deliveries()).toEqual([])
  await evaluateAt(2)
  expect(await incidents()).toEqual([])
})

import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import type { AlertWebhook, IssueCondition, IssuesNotice } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  requestSpan,
  storeTraces,
} from '@vittas/testing'
import { eq, sql } from 'drizzle-orm'
import { type FoundIssue, resolveRecovered, saveIssues } from '../issues'
import type { JobContext } from '../job'
import { testContext } from '../test-context'
import { deliverNotifications } from './deliver-notifications'
import { groupErrors } from './group-errors'
import { tellNewIssues } from './tell-new-issues'

const { alertIssue, alertNotice, alertRule, alertRuleDestination, destination, issue } = schema

const MINUTE = 60_000
const ABOUT_ERRORS: IssueCondition = {
  metric: 'newIssue',
  environment: null,
  routeId: null,
  kinds: ['error'],
}

type IssuesWebhook = Extract<AlertWebhook, IssuesNotice>

let db: Awaited<ReturnType<typeof createTestDatabases>>
let context: JobContext
let project: Awaited<ReturnType<typeof createTestProject>>['project']
let received: IssuesWebhook[]

const receiver = Bun.serve({
  port: 0,
  async fetch(request) {
    received.push((await request.json()) as IssuesWebhook)
    return new Response('ok')
  },
})

beforeAll(async () => {
  db = await createTestDatabases()
  context = testContext(db, { publicUrl: 'https://vittas.example.com' })
})
beforeEach(async () => {
  project = (await createTestProject(db.postgres, 'Shop')).project
  received = []
})
afterEach(async () => {
  await db.postgres.delete(alertRule)
  await db.postgres.delete(schema.project)
})
afterAll(async () => {
  await receiver.stop(true)
  await db.drop()
})

async function createRule(condition: Partial<IssueCondition> = {}, projectId: string | null = project.id) {
  const { organizationId } = project
  const [rule] = await db.postgres
    .insert(alertRule)
    .values({ organizationId, projectId, name: 'New issues', condition: { ...ABOUT_ERRORS, ...condition } })
    .returning()
  const [webhook] = await db.postgres
    .insert(destination)
    .values({ organizationId, kind: 'webhook', name: '#backend', target: receiver.url.href })
    .returning()
  await db.postgres.insert(alertRuleDestination).values({ ruleId: rule!.id, destinationId: webhook!.id })
  return rule!
}

type Failure = { minutesAgo?: number; environment?: string; projectId?: string }

/** A request that failed in each of these functions, and the issues that come from them */
async function fail(
  functions: string[],
  { minutesAgo = 0, environment, projectId = project.id }: Failure = {},
) {
  await storeTraces(
    db.clickhouse,
    projectId,
    functions.map((fn) => [
      requestSpan({
        startMs: Date.now() - minutesAgo * MINUTE,
        failed: true,
        exceptions: [exceptionIn(fn, `${fn} failed`)],
        ...(environment && { environment }),
      }),
    ]),
  )
  await groupErrors.run(context)
}

async function tell() {
  await tellNewIssues.run(context)
  await deliverNotifications.run(context)
}

/** The rule said something, and that is now more than a few minutes ago */
const timePasses = () =>
  db.postgres.update(alertNotice).set({ createdAt: sql`${alertNotice.createdAt} - interval '6 minutes'` })

const titlesOf = ({ issues }: IssuesWebhook) => issues.map(({ title }) => title)

test('a new error is told once, with where it broke, however often it happens after that', async () => {
  await createRule()
  await fail(['checkout'])
  await tell()
  expect(received).toHaveLength(1)
  expect(received[0]).toMatchObject({
    event: 'newIssues',
    project: { name: 'Shop' },
    rule: { name: 'New issues', route: null },
    total: 1,
    issues: [
      {
        kind: 'error',
        title: 'TypeError: checkout failed',
        service: 'shop',
        environment: 'production',
        route: 'GET /orders',
        reopenedAt: null,
        evidence: [
          { type: 'exception', count: 1, stack: [{ fn: 'checkout', file: 'src/orders.ts', line: 3 }] },
        ],
      },
    ],
    url: expect.stringMatching(/^https:\/\/vittas\.example\.com\/errors\//),
  })

  await timePasses()
  await fail(['checkout', 'checkout'])
  await tell()
  expect(received).toHaveLength(1)
})

test('what is new right after a message waits for the next one, which has all of it', async () => {
  await createRule()
  await fail(['checkout'])
  await tell()
  for (const fn of ['refund', 'cancel']) {
    await fail([fn])
    await tell()
  }
  expect(received).toHaveLength(1)

  await timePasses()
  await tell()
  await tell()
  expect(received).toHaveLength(2)
  expect(received[1]!.text).toStartWith('New issues: 2 new issues\n')
  expect(titlesOf(received[1]!)).toEqual(['TypeError: refund failed', 'TypeError: cancel failed'])
})

test('an error that began while the worker was stopped for hours is told when it is back', async () => {
  await createRule()
  await fail(['checkout'], { minutesAgo: 20 * 60 })
  await tell()
  expect(received.map(titlesOf)).toEqual([['TypeError: checkout failed']])
})

const slowerRoute = (overrides: Partial<FoundIssue> = {}): FoundIssue => ({
  projectId: project.id,
  kind: 'latency_regression',
  fingerprint: 'slower',
  title: 'GET /orders slowed from 90 ms to 480 ms',
  service: 'shop',
  environment: 'production',
  routeId: 'orders',
  impact: null,
  evidence: [],
  firstSeenAt: new Date(),
  lastSeenAt: new Date(),
  ...overrides,
})

const save = (...issues: FoundIssue[]) => db.postgres.transaction((tx) => saveIssues(tx, issues))

test('a rule hears of the kinds of issues it was made for, and the ones that make requests fail come first', async () => {
  await createRule()
  await createRule({ kinds: ['error', 'latency_regression'] })
  await save(slowerRoute())
  await fail(['checkout'])
  await tell()
  expect(received.map(titlesOf).toSorted((a, b) => a.length - b.length)).toEqual([
    ['TypeError: checkout failed'],
    ['TypeError: checkout failed', 'GET /orders slowed from 90 ms to 480 ms'],
  ])
})

test('a rule about one environment or route hears nothing of the others', async () => {
  await createRule({ environment: 'production' })
  await fail(['checkout'], { environment: 'staging' })
  await tell()
  expect(received).toEqual([])
  await fail(['checkout'])
  await tell()
  expect(received.map(({ issues }) => issues.map(({ environment }) => environment))).toEqual([['production']])

  await createRule({ kinds: ['latency_regression'], routeId: 'refunds' })
  await save(slowerRoute())
  await tell()
  expect(received).toHaveLength(1)
})

test('an issue that comes back after it was resolved is told again, and one that was ignored is not', async () => {
  await createRule()
  await fail(['checkout', 'refund'])
  await tell()
  await db.postgres
    .update(issue)
    .set({ status: 'resolved', resolvedAt: new Date(Date.now() - 1) })
    .where(eq(issue.title, 'TypeError: checkout failed'))
  await db.postgres
    .update(issue)
    .set({ status: 'ignored' })
    .where(eq(issue.title, 'TypeError: refund failed'))
  await timePasses()
  await fail(['checkout', 'refund'])
  await tell()
  expect(received).toHaveLength(2)
  expect(received[1]!.issues).toMatchObject([
    { title: 'TypeError: checkout failed', reopenedAt: expect.any(Number) },
  ])
  expect(received[1]!.text).toContain('It was resolved, and happened again on')
})

test('a rule for all projects tells about each one on its own, and never about the sample data', async () => {
  const other = async (name: string) => (await createTestProject(db.postgres, name)).project
  const [blog, sample] = [await other('Blog'), await other('Sample')]
  await db.postgres.update(schema.project).set({ sample: 'ready' }).where(eq(schema.project.id, sample.id))
  await createRule({}, null)
  for (const { id } of [project, blog, sample]) await fail(['checkout'], { projectId: id })
  await tell()
  expect(received.map((body) => body.project.name).toSorted()).toEqual(['Blog', 'Shop'])
})

test('a flood of new errors is one message that counts them and names the first 50', async () => {
  await createRule()
  // A fingerprint has no digits
  const nameOf = (n: number) => String.fromCharCode(...Array.from(String(n), (digit) => 97 + Number(digit)))
  await fail(Array.from({ length: 900 }, (_, n) => nameOf(n)))
  await tell()
  expect(received).toHaveLength(1)
  expect(received[0]).toMatchObject({ total: 900 })
  expect(received[0]!.issues).toHaveLength(50)
  expect(await db.postgres.$count(alertIssue, sql`${alertIssue.noticeId} is null`)).toBe(0)
})

test('two workers that look at the same time send one message', async () => {
  await createRule()
  await fail(['checkout'])
  await Promise.all([tellNewIssues.run(context), tellNewIssues.run(context)])
  await deliverNotifications.run(context)
  expect(received).toHaveLength(1)
})

test('an issue that is over before its message goes out is not told, until it comes back', async () => {
  await createRule({ kinds: ['error', 'latency_regression'] })
  await db.postgres.transaction(async (tx) => {
    await saveIssues(tx, [slowerRoute()])
    await resolveRecovered(tx, project.id, ['slower'], Date.now())
  })
  await tell()
  await fail(['checkout'])
  await tell()
  expect(received.map(titlesOf)).toEqual([['TypeError: checkout failed']])

  await timePasses()
  await save(slowerRoute({ lastSeenAt: new Date(Date.now() + MINUTE) }))
  await tell()
  expect(received.map(titlesOf).slice(1)).toEqual([['GET /orders slowed from 90 ms to 480 ms']])
})

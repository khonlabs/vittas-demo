import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { toRows } from '@vittas/clickhouse'
import type { ExplanationStatusSchema } from '@vittas/contracts'
import { assembleTrace, type RawException } from '@vittas/core'
import { schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  requestSpan,
  storeTraces,
} from '@vittas/testing'
import { eq, isNull } from 'drizzle-orm'
import { groupErrors } from '../jobs/group-errors'
import { tellNewIssues } from '../jobs/tell-new-issues'
import { testContext } from '../test-context'
import { timesInLastDay } from './stored-errors'

const MINUTE = 60_000
const NOW = Date.now()
const ZONES = ['Mars/Olympus', 'Moon/Base', 'Asia/Nowhere', 'Europe/Atlantis', 'Bangkok', 'local time']

let db: Awaited<ReturnType<typeof createTestDatabases>>
let projectId: string

const run = () => groupErrors.run(testContext(db))

const failedRequest = (exception: RawException, minutesAgo = 5) =>
  requestSpan({ startMs: NOW - minutesAgo * MINUTE - 10, failed: true, exceptions: [exception] })
const fail = (...exceptions: RawException[]) =>
  storeTraces(
    db.clickhouse,
    projectId,
    exceptions.map((exception) => [failedRequest(exception)]),
  )
const unknownZone = (zone: string) => exceptionIn('toZone', `Unknown time zone ${zone}`)

/** Stores an error the way that an older version of Vittas would have, which grouped errors in another way */
async function failWithOlderVittas(fingerprint: string, exception: RawException) {
  const { exceptions } = toRows(projectId, assembleTrace([failedRequest(exception, 60)]), {
    keep: false,
    reason: null,
  })
  await db.clickhouse.insert(
    'exceptions',
    exceptions.map((row) => ({ ...row, fingerprint })),
  )
  const [issue] = await db.postgres
    .insert(schema.issue)
    .values({
      projectId,
      kind: 'error',
      fingerprint,
      title: fingerprint,
      service: 'shop',
      environment: 'production',
      impact: 'unknown',
      evidence: [],
      firstSeenAt: new Date(NOW - 60 * MINUTE - 10),
      lastSeenAt: new Date(NOW - 60 * MINUTE),
    })
    .returning()
  await db.postgres
    .insert(schema.errorFingerprint)
    .values({ projectId, fingerprint, issueId: issue!.id, method: 0 })
  return issue!
}

const issues = () =>
  db.postgres.query.issue.findMany({
    where: { projectId },
    with: { explanations: true, fingerprints: true },
    orderBy: { createdAt: 'asc', firstSeenAt: 'asc' },
  })
/** How often the error of an issue happened, in every wording that leads to it */
const timesOf = async (issue: { id: string; fingerprint: string }) =>
  (await timesInLastDay(db, projectId, [issue])).get(issue.id)
const issueOf = async (zone: string) =>
  (await issues()).find(({ title }) => title.endsWith(`Unknown time zone ${zone}`))!

const change = (id: string, set: Partial<typeof schema.issue.$inferInsert>) =>
  db.postgres.update(schema.issue).set(set).where(eq(schema.issue.id, id))

const explain = (issueId: string, status: (typeof ExplanationStatusSchema.options)[number]) =>
  db.postgres
    .insert(schema.issueExplanation)
    .values({ issueId, status, provider: 'openai', model: 'test', evidence: [] })

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())
beforeEach(async () => {
  projectId = (await createTestProject(db.postgres, 'Shop')).project.id
})

test('from the fifth message on, errors that differ only in a word are one issue with everything of the others', async () => {
  for (const [i, zone] of ZONES.slice(0, 4).entries())
    await storeTraces(db.clickhouse, projectId, [[failedRequest(unknownZone(zone), 60 - i * 10)]])
  await run()
  const apart = await issues()
  expect(apart).toHaveLength(4)

  await fail(unknownZone(ZONES[4]!))
  await run()
  const [joined, ...others] = await issues()
  expect(others).toEqual([])
  expect(joined).toMatchObject({
    id: apart[0]!.id,
    status: 'open',
    firstSeenAt: new Date(NOW - 60 * MINUTE),
    lastSeenAt: new Date(NOW - 5 * MINUTE),
  })
  expect(await timesOf(joined!)).toBe(5)

  await fail(unknownZone(ZONES[5]!))
  await run()
  await run()
  const [after, ...more] = await issues()
  expect(more).toEqual([])
  expect(after!.id).toBe(joined!.id)
  expect(await timesOf(after!)).toBe(6)
  expect(after!.fingerprints).toHaveLength(6)
})

test('thousands of errors at once about IDs that look like words are one issue', async () => {
  const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-0123456789'
  let seed = 7
  const id = () =>
    Array.from({ length: 10 }, () => letters[(seed = (seed * 48271) % 2147483647) % letters.length]).join('')
  await fail(...Array.from({ length: 3000 }, () => exceptionIn('findOrder', `No order with the ID ${id()}`)))
  await run()
  expect(await issues()).toHaveLength(1)
})

test('what someone decided about one message counts for the others, unless the error happened after it was resolved', async () => {
  await fail(...ZONES.slice(0, 4).map(unknownZone))
  await run()
  const resolvedAt = new Date(NOW - 4 * MINUTE)
  await change((await issueOf(ZONES[2]!)).id, { status: 'resolved', resolvedAt })
  await storeTraces(db.clickhouse, projectId, [[failedRequest(unknownZone(ZONES[4]!), 10)]])
  await run()
  expect(await issues()).toMatchObject([{ status: 'resolved', resolvedAt }])

  await storeTraces(db.clickhouse, projectId, [[failedRequest(unknownZone(ZONES[5]!), 1)]])
  await run()
  expect(await issues()).toMatchObject([
    { status: 'open', resolvedAt: null, reopenedAt: new Date(NOW - 1 * MINUTE) },
  ])
})

test('an error that comes back at the moment when its messages become one issue starts anew', async () => {
  await fail(...ZONES.slice(0, 4).map(unknownZone))
  await run()
  for (const { id } of await issues()) await change(id, { worsenedAt: new Date(NOW - 20 * MINUTE) })
  const resolvedAt = new Date(NOW - 4 * MINUTE)
  await change((await issueOf(ZONES[2]!)).id, { status: 'resolved', resolvedAt })
  await storeTraces(db.clickhouse, projectId, [[failedRequest(unknownZone(ZONES[0]!), 2)]])
  await run()
  await storeTraces(db.clickhouse, projectId, [[failedRequest(unknownZone(ZONES[4]!), 10)]])
  await run()
  expect(await issues()).toMatchObject([
    { status: 'open', reopenedAt: new Date(NOW - 2 * MINUTE), worsenedAt: null },
  ])
})

test('an error that someone ignored stays ignored when its other messages turn out to be the same', async () => {
  await fail(...ZONES.slice(0, 4).map(unknownZone))
  await run()
  await change((await issueOf(ZONES[3]!)).id, { status: 'ignored' })
  await fail(unknownZone(ZONES[4]!))
  await run()
  expect(await issues()).toMatchObject([{ status: 'ignored' }])
})

test('explanations move to the issue that stays, and only one of them still waits for its answer', async () => {
  await fail(...ZONES.slice(0, 4).map(unknownZone))
  await run()
  const apart = await issues()
  await explain(apart[3]!.id, 'ready')
  await explain(apart[1]!.id, 'pending')
  await explain(apart[2]!.id, 'pending')
  await fail(unknownZone(ZONES[4]!))
  await run()
  const [joined] = await issues()
  expect(joined!.explanations.map(({ status }) => status).toSorted()).toEqual(['pending', 'ready'])
})

test('what people asked about each of the issues is in the chat of the one that stays', async () => {
  await fail(...ZONES.slice(0, 4).map(unknownZone))
  await run()
  for (const { id } of await issues())
    await db.postgres
      .insert(schema.chatQuestion)
      .values({ projectId, issueId: id, text: 'Why?', provider: 'openai', model: 'test', evidence: [] })
  await fail(unknownZone(ZONES[4]!))
  await run()
  const [joined, ...others] = await issues()
  expect(others).toEqual([])
  expect(await db.postgres.$count(schema.chatQuestion, eq(schema.chatQuestion.issueId, joined!.id))).toBe(4)
})

/** A rule about new errors, and how many messages it has sent and still has to send */
async function createRule() {
  const { organizationId } = (await db.postgres.query.project.findFirst({ where: { id: projectId } }))!
  await db.postgres.insert(schema.alertRule).values({
    organizationId,
    projectId,
    name: 'New issues',
    condition: { metric: 'newIssue', environment: null, routeId: null, kinds: ['error'] },
  })
  const waiting = () => db.postgres.$count(schema.alertIssue, isNull(schema.alertIssue.noticeId))
  return { tell: () => tellNewIssues.run(testContext(db)), waiting }
}

test('messages of one error that still wait to be told are told once', async () => {
  const { tell, waiting } = await createRule()
  await fail(...ZONES.slice(0, 4).map(unknownZone))
  await run()
  expect(await waiting()).toBe(4)
  await fail(unknownZone(ZONES[4]!))
  await run()
  await tell()
  const notices = await db.postgres.query.alertNotice.findMany({ where: { projectId } })
  expect(notices.map(({ notice }) => notice)).toMatchObject([{ total: 1 }])
  expect(await waiting()).toBe(0)
})

test.each([
  { resolved: false, told: 0 },
  { resolved: true, told: 1 },
])(
  'another message of a known error is told $told more times when resolved is $resolved',
  async ({ resolved, told }) => {
    const { tell, waiting } = await createRule()
    await storeTraces(
      db.clickhouse,
      projectId,
      ZONES.slice(0, 2).map((zone) => [failedRequest(unknownZone(zone), 60)]),
    )
    await run()
    await tell()
    if (resolved)
      for (const { id } of await issues())
        await change(id, { status: 'resolved', resolvedAt: new Date(NOW - 30 * MINUTE) })
    await fail(...ZONES.slice(2, 4).map(unknownZone))
    await run()
    expect(await waiting()).toBe(2)
    await fail(unknownZone(ZONES[4]!))
    await run()
    expect(await issues()).toMatchObject([{ status: 'open' }])
    expect(await waiting()).toBe(told)
  },
)

test('an update that groups errors in another way keeps the issues of known errors with their status', async () => {
  const { id } = await failWithOlderVittas('older', exceptionIn('pay', 'Card declined'))
  await change(id, { status: 'ignored' })
  const another = await failWithOlderVittas('unrelated', exceptionIn('refund', 'No such payment'))

  await fail(exceptionIn('pay', 'Card declined'))
  await run()
  expect(await issues()).toMatchObject([
    { id, status: 'ignored', lastSeenAt: new Date(NOW - 5 * MINUTE) },
    { id: another.id },
  ])
  // Its own first error after the update comes later
  await fail(exceptionIn('refund', 'No such payment'))
  await run()
  expect((await issues()).map((issue) => issue.id)).toEqual([id, another.id])
})

test('issues that an older version held apart become one when they are the same error today', async () => {
  const first = await failWithOlderVittas('older-1', exceptionIn('pay', 'Card 4242 declined'))
  await failWithOlderVittas('older-2', exceptionIn('pay', 'Card 1881 declined'))
  await fail(exceptionIn('pay', 'Card 7777 declined'))
  await run()
  const [joined, ...others] = await issues()
  expect(others).toEqual([])
  expect(joined!.id).toBe(first.id)
  expect(await timesOf(joined!)).toBe(3)
})

const fromDotnet = (...frames: string[]): RawException => ({
  ...exceptionIn('', 'Coupon SPRING has expired', 'Shop.Pricing.CouponException'),
  stacktrace: ['Shop.Pricing.CouponException: Coupon SPRING has expired', ...frames].join('\n'),
})
const APPLY = '   at Shop.Pricing.Coupons.Apply(String code) in /app/Pricing/Coupons.cs:line 31'
const CHECK = '   at Shop.Pricing.Coupons.Check(String code) in /app/Pricing/Coupons.cs:line 52'
const PREVIEW =
  '   at Shop.Orders.OrderService.Preview(NewOrder order) in /app/Orders/OrderService.cs:line 88'

test.each([
  ['before', [APPLY, PREVIEW], [PREVIEW]],
  ['after', [PREVIEW], [APPLY, PREVIEW]],
])(
  'an error of .NET is the same issue when it was first seen %s the function moved into its caller',
  async (_, first, then) => {
    await fail(fromDotnet(...first))
    await run()
    await fail(fromDotnet(...then))
    await run()
    const [issue, ...others] = await issues()
    expect(others).toEqual([])
    expect(await timesOf(issue!)).toBe(2)
  },
)

test('two errors of .NET that would look the same inside their caller stay two issues', async () => {
  await fail(fromDotnet(APPLY, PREVIEW), fromDotnet(CHECK, PREVIEW))
  await run()
  await fail(fromDotnet(PREVIEW))
  await run()
  expect(await issues()).toHaveLength(3)
})

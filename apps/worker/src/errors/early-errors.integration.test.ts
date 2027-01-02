import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { errorsDuring } from '@vittas/alerts'
import type { IssueCondition } from '@vittas/contracts'
import type { RawException, Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  requestSpan,
  storeTraces,
} from '@vittas/testing'
import type { JobContext } from '../job'
import { groupErrors } from '../jobs/group-errors'
import { tellNewIssues } from '../jobs/tell-new-issues'
import { testContext } from '../test-context'
import { tracesToSettle } from './early-errors'

const MINUTE = 60_000
const NOW = Date.now()
const HARMFUL: IssueCondition = { metric: 'newIssue', environment: null, routeId: null, kinds: ['error'] }

let db: Awaited<ReturnType<typeof createTestDatabases>>
let context: JobContext
let projectId: string
let organizationId: string

beforeAll(async () => {
  db = await createTestDatabases()
  context = testContext(db)
})
afterAll(() => db.drop())
beforeEach(async () => {
  await db.postgres.delete(schema.project)
  const { project } = await createTestProject(db.postgres, 'Shop')
  projectId = project.id
  organizationId = project.organizationId
})

const run = () => groupErrors.run(context)
const storePart = (...spans: [Span, ...Span[]]) => storeTraces(db.clickhouse, projectId, [spans])

const DECLINED = exceptionIn('charge', 'card declined')
/** No code of the app is in the stack, so the route tells errors like this one apart */
const INVALID_TIME: RawException = {
  ...exceptionIn('', 'Invalid time value', 'RangeError'),
  stacktrace: 'RangeError: Invalid time value\n    at Date.toISOString (<anonymous>)',
}

/** A job that took 5 minutes. Its third step threw after 20 seconds, so that step is stored long before the job ends. */
function longJob({
  minutesAgo = 10,
  ends = 'well' as 'well' | 'with it',
  exception = DECLINED,
  name = 'send invoices',
} = {}) {
  const job = requestSpan({
    name,
    kind: 'consumer',
    layer: 'job',
    startMs: NOW - minutesAgo * MINUTE,
    durationMs: 5 * MINUTE,
    failed: ends === 'with it',
    // The SDKs write the error that ends a job into its status
    ...(ends === 'with it' && { statusMessage: exception.message }),
    attributes: { 'vittas.job.name': name },
  })
  const step = (at: number, overrides: Partial<Span> = {}) =>
    requestSpan({
      name: 'POST payments',
      kind: 'client',
      layer: 'external',
      traceId: job.traceId,
      parentSpanId: job.spanId,
      startMs: job.startMs + at,
      durationMs: 5,
      attributes: {},
      ...overrides,
    })
  const failing = step(20_000, { failed: true, statusMessage: exception.message, exceptions: [exception] })
  return { job, failing, early: [step(1000), step(10_000), failing] as [Span, ...Span[]] }
}

const issues = () => db.postgres.query.issue.findMany({ where: { projectId } })
async function onlyIssue() {
  const [issue, ...others] = await issues()
  expect(others).toEqual([])
  return issue!
}
const exceptions = () =>
  db.clickhouse.query
    .table('exceptions')
    .select(['route', 'route_id', 'impact'])
    .where('project_id', 'eq', projectId)
    .execute()

describe('an error in a job that still runs', () => {
  test('is an issue right away, and has the job and what it did as soon as the job ends', async () => {
    const { job, early } = longJob()
    await storePart(...early)
    await run()
    expect(await onlyIssue()).toMatchObject({ impact: 'unknown', routeId: null, status: 'open' })

    await storePart(job)
    await run()
    const [stored] = await exceptions()
    expect(stored).toMatchObject({ route: 'send invoices', impact: 'handled' })
    expect(await onlyIssue()).toMatchObject({ impact: 'handled', routeId: stored!.route_id })
  })

  test('failed the job when the job ended with it', async () => {
    const { job, early } = longJob({ ends: 'with it' })
    await storePart(...early)
    await run()
    await storePart(job)
    await run()
    const [stored] = await exceptions()
    expect(stored).toMatchObject({ route: 'send invoices', impact: 'failed' })
    expect(await onlyIssue()).toMatchObject({ impact: 'failed', routeId: stored!.route_id })
  })

  test('is not corrected twice', async () => {
    const { job, early } = longJob()
    await storePart(...early)
    expect(await tracesToSettle(context)).toEqual([])
    await storePart(job)
    expect(await tracesToSettle(context)).toHaveLength(1)
    await run()
    expect(await tracesToSettle(context)).toEqual([])
    const before = await onlyIssue()
    await run()
    expect(await onlyIssue()).toEqual(before)
  })

  test('gets its route hours after the first one, when the evidence is settled', async () => {
    const { job, early } = longJob({ ends: 'with it' })
    await storePart(...early)
    await run()
    await db.postgres.update(schema.issue).set({ createdAt: new Date(NOW - 180 * MINUTE) })
    const { evidence } = await onlyIssue()
    await storePart(job)
    await run()
    expect(await onlyIssue()).toMatchObject({ impact: 'failed', routeId: expect.any(String), evidence })
  })

  test('has nothing to do with the request that queued the job, which ended long ago', async () => {
    const { job, early } = longJob({ ends: 'with it' })
    const request = requestSpan({ traceId: job.traceId, startMs: job.startMs - 50, durationMs: 40 })
    await storePart(request)
    await storePart(...early)
    await run()
    expect(await onlyIssue()).toMatchObject({ impact: 'unknown', routeId: null })

    await storePart({ ...job, parentSpanId: request.spanId })
    await run()
    expect(await exceptions()).toMatchObject([{ route: 'send invoices', impact: 'failed' }])
    expect(await onlyIssue()).toMatchObject({ impact: 'failed' })
  })

  test('finds its job through the steps in between', async () => {
    const { job, failing } = longJob()
    const around: Span = { ...failing, exceptions: [], failed: false, statusMessage: '', layer: 'provider' }
    const outer = { ...around, spanId: 'a'.repeat(16), durationMs: 90_000 }
    const inner = { ...around, spanId: 'b'.repeat(16), parentSpanId: outer.spanId, durationMs: 70_000 }
    await storePart({ ...failing, parentSpanId: inner.spanId })
    await run()
    await storePart(inner)
    await storePart(outer)
    await run()
    expect(await onlyIssue()).toMatchObject({ impact: 'unknown', routeId: null })
    await storePart(job)
    await run()
    expect(await onlyIssue()).toMatchObject({ impact: 'handled' })
  })

  test('does not take back what is known from other jobs', async () => {
    const before = longJob({ minutesAgo: 30 })
    await storePart(before.job, ...before.early)
    await run()
    const known = await onlyIssue()
    expect(known).toMatchObject({ impact: 'handled' })

    await storePart(...longJob().early)
    await run()
    expect(await onlyIssue()).toMatchObject({ impact: 'handled', routeId: known.routeId, worsenedAt: null })
  })

  test('is the same error as in jobs that end quickly, even when only the route tells it apart', async () => {
    const short = longJob({ minutesAgo: 30, exception: INVALID_TIME })
    await storePart(short.job, ...short.early)
    await run()
    const long = longJob({ exception: INVALID_TIME })
    await storePart(...long.early)
    await run()
    expect(await issues()).toHaveLength(2)
    await storePart(long.job)
    await run()
    expect(await onlyIssue()).toMatchObject({
      impact: 'handled',
      firstSeenAt: new Date(NOW - 30 * MINUTE + 20_005),
    })
  })
})

test('errors of a route include those that were stored before their job ended', async () => {
  const { job, early } = longJob({ ends: 'with it' })
  await storePart(...early)
  await run()
  const during = (routeId: string | null) =>
    errorsDuring(context, projectId, {
      from: NOW - 20 * MINUTE,
      to: NOW,
      environment: null,
      routeId,
    })
  await storePart(job)
  await run()
  const { routeId } = await onlyIssue()
  expect(await during(routeId)).toHaveLength(1)
})

describe('a message about an error in a job that still runs', () => {
  const addRule = async (condition: Partial<IssueCondition> = {}) =>
    (
      await db.postgres
        .insert(schema.alertRule)
        .values({ organizationId, projectId, name: 'New', condition: { ...HARMFUL, ...condition } })
        .returning()
    )[0]!
  const told = async () => {
    await tellNewIssues.run(context)
    return db.postgres.query.alertNotice.findMany()
  }

  test('goes out at once, and not again when the job fails', async () => {
    await addRule()
    const { job, early } = longJob({ ends: 'with it' })
    await storePart(...early)
    await run()
    expect(await told()).toHaveLength(1)
    await storePart(job)
    await run()
    expect(await told()).toHaveLength(1)
    expect(await db.postgres.query.alertIssue.findMany()).toHaveLength(1)
  })

  test('goes to a rule about the job when it ends, if it failed because of it', async () => {
    const first = longJob({ ends: 'with it' })
    await storePart(...first.early)
    await run()
    const other = longJob({ name: 'send reminders' })
    await storePart(other.job)
    await storePart(first.job)
    const routes = await db.clickhouse.query
      .table('requests')
      .select(['route', 'route_id'])
      .where('project_id', 'eq', projectId)
      .execute()
    const idOf = new Map(routes.map(({ route, route_id }) => [route, route_id]))
    const rule = await addRule({ routeId: idOf.get('send invoices')! })
    await addRule({ routeId: idOf.get('send reminders')! })
    await run()
    await told()
    expect(await db.postgres.query.alertIssue.findMany()).toMatchObject([{ ruleId: rule.id }])
    await run()
    expect(await db.postgres.query.alertIssue.findMany()).toHaveLength(1)
  })

  test('is not sent any more when it waited, and the job handled the error meanwhile', async () => {
    await addRule()
    const { job, early } = longJob()
    await storePart(...early)
    await run()
    await storePart(job)
    await run()
    expect(await told()).toEqual([])
  })
})

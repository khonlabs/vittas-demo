import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { RawException, Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  requestSpan,
  storeTrace,
  storeTraces,
} from '@vittas/testing'
import { eq } from 'drizzle-orm'
import { groupErrors } from '../jobs/group-errors'
import { testContext } from '../test-context'

const MINUTE = 60_000
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>
let projectId: string

const run = () => groupErrors.run(testContext(db))

const RESET: RawException = {
  ...exceptionIn('', 'read ECONNRESET', 'Error'),
  stacktrace:
    'Error: read ECONNRESET\n    at TLSWrap.onStreamRead (node:internal/stream_base_commons:216:20)',
}

/** A call that failed inside a request, which the app caught unless `failed` */
function callIn({ failed = false, minutesAgo = 10, answered = true } = {}) {
  const request = requestSpan({ startMs: NOW - minutesAgo * MINUTE - 10, durationMs: 10, failed })
  const call = requestSpan({
    name: 'GET rates',
    startMs: request.startMs + 1,
    durationMs: 2,
    traceId: request.traceId,
    parentSpanId: request.spanId,
    kind: 'client',
    layer: 'external',
    failed: true,
    attributes: {},
    exceptions: [RESET],
  })
  return { request, call, spans: (answered ? [request, call] : [call]) as [Span, ...Span[]] }
}
const store = (...traces: [Span, ...Span[]][]) => storeTraces(db.clickhouse, projectId, traces)
const storeCall = (options?: Parameters<typeof callIn>[0]) => store(callIn(options).spans)

/** The only issue of the project */
async function onlyIssue() {
  const [issue, ...others] = await db.postgres.query.issue.findMany({ where: { projectId } })
  expect(others).toEqual([])
  return issue!
}
const change = (set: Partial<typeof schema.issue.$inferInsert>) =>
  db.postgres.update(schema.issue).set(set).where(eq(schema.issue.projectId, projectId))

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())
beforeEach(async () => {
  projectId = (await createTestProject(db.postgres, 'Shop')).project.id
})

test('an error that the app handled says so, until it fails a request, and never takes that back', async () => {
  await storeCall()
  await run()
  expect(await onlyIssue()).toMatchObject({ status: 'open', impact: 'handled' })
  await storeCall({ minutesAgo: 5, failed: true })
  await run()
  expect(await onlyIssue()).toMatchObject({ impact: 'failed' })
  await storeCall({ minutesAgo: 1 })
  await run()
  expect(await onlyIssue()).toMatchObject({ impact: 'failed', lastSeenAt: new Date(NOW - MINUTE - 7) })
})

test('a request that failed earlier but arrives later still counts', async () => {
  await storeCall({ minutesAgo: 5 })
  await storeCall({ minutesAgo: 15 })
  await run()
  await storeCall({ minutesAgo: 10, failed: true })
  await run()
  expect(await onlyIssue()).toMatchObject({ impact: 'failed' })
})

test('a library that runs into an error by itself leaves an issue that hurts nobody', async () => {
  await storeTrace(db.clickhouse, projectId, [{ ...callIn().call, parentSpanId: null }])
  await run()
  expect(await onlyIssue()).toMatchObject({ status: 'open', impact: 'background', routeId: null })
})

test('an error that someone resolved by catching it comes back as handled, whatever it did before', async () => {
  await storeCall({ minutesAgo: 30, failed: true })
  await run()
  await change({ status: 'resolved', resolvedAt: new Date(NOW - 20 * MINUTE) })
  await storeCall({ minutesAgo: 10 })
  await run()
  expect(await onlyIssue()).toMatchObject({ status: 'open', impact: 'handled' })
  await storeCall({ minutesAgo: 5 })
  await run()
  expect(await onlyIssue()).toMatchObject({ impact: 'handled' })
  await storeCall({ minutesAgo: 1, failed: true })
  await run()
  expect(await onlyIssue()).toMatchObject({ impact: 'failed' })
})

describe('an error that arrived without the step around it', () => {
  test('is handled when its request was fine', async () => {
    const { request, call } = callIn()
    await store([request])
    await store([call])
    await run()
    expect(await onlyIssue()).toMatchObject({ impact: 'handled' })
  })

  test('failed its request when that failed, whatever other requests did with it', async () => {
    const { request, call } = callIn({ failed: true })
    await store([request])
    await store([call])
    await storeCall()
    await run()
    expect(await onlyIssue()).toMatchObject({ impact: 'failed' })
  })

  test('says that nobody knows what it did when its request never arrives', async () => {
    await storeCall({ answered: false })
    await run()
    expect(await onlyIssue()).toMatchObject({ impact: 'unknown' })
  })
})

test('an issue that several errors became has done the worst of them', async () => {
  const zones = ['Mars/Olympus', 'Moon/Base', 'Asia/Nowhere', 'Europe/Atlantis', 'Bangkok']
  const unknownZone = (zone: string, failed: boolean) =>
    requestSpan({
      startMs: NOW - 5 * MINUTE,
      failed,
      exceptions: [exceptionIn('toZone', `Unknown time zone ${zone}`)],
    })
  await store(...zones.slice(0, 4).map((zone, i): [Span] => [unknownZone(zone, i === 2)]))
  await run()
  await store([unknownZone(zones[4]!, false)])
  await run()
  expect(await onlyIssue()).toMatchObject({ impact: 'failed' })
})

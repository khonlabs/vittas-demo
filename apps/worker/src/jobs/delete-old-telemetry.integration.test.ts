import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { selectErrorGroups, storedParts, usageByDay } from '@vittas/clickhouse'
import { DEFAULT_RETENTION, type StoredTable } from '@vittas/contracts'
import { DAY_MS, sizeOf } from '@vittas/core'
import { saveRetention, schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  logLine,
  metricPoint,
  requestSpan,
  storeErrorIssue,
  storeLogs,
  storeMetrics,
  storeTraces,
} from '@vittas/testing'
import { testContext } from '../test-context'
import { deleteOldTelemetry } from './delete-old-telemetry'

const PROJECT = crypto.randomUUID()
const NOW = Date.now()
/** Tables with one partition a day. The counts per minute have one a week. */
const DAILY: StoredTable[] = ['requests', 'spans', 'exceptions', 'logs', 'metric_points']

let db: Awaited<ReturnType<typeof createTestDatabases>>

beforeAll(async () => {
  db = await createTestDatabases()
})
afterEach(async () => {
  // Deleting rows would leave parts whose size still changes
  for (const table of [...DAILY, 'request_stats_1m', 'error_groups'])
    await db.clickhouse.client.command({ query: `TRUNCATE TABLE ${table}` })
  await db.postgres.delete(schema.retention)
  await db.postgres.delete(schema.telemetryImport)
})
afterAll(() => db.drop())

/** One failed request, one line in the log and one metric on each of these days */
async function store(daysAgo: number[], project = PROJECT) {
  const times = daysAgo.map((ago) => NOW - ago * DAY_MS)
  await storeTraces(
    db.clickhouse,
    project,
    times.map((startMs) => [
      requestSpan({ startMs, failed: true, exceptions: [exceptionIn(`at${startMs}`)] }),
    ]),
  )
  await storeLogs(
    db.clickhouse,
    project,
    times.map((timeMs) => logLine({ timeMs })),
  )
  await storeMetrics(
    db.clickhouse,
    project,
    times.map((timeMs) => metricPoint({ timeMs })),
  )
}
const run = () => deleteOldTelemetry(null).run(testContext(db))

/** How many days ago the days are that a table still has rows of */
async function daysIn(table: StoredTable) {
  const parts = await storedParts(db.clickhouse)
  return parts.filter((part) => part.table === table).map(({ from }) => Math.floor((NOW - from) / DAY_MS))
}

test('requests, errors and logs expire before metrics, and the saved days take effect without a restart', async () => {
  await store([100, 40, 10, 0])
  await run()
  for (const table of ['requests', 'spans', 'exceptions', 'logs'] as const)
    expect(await daysIn(table)).toEqual([10, 0])
  expect(await daysIn('metric_points')).toEqual([40, 10, 0])

  await saveRetention(db.postgres, { detailDays: 5, numberDays: 20, maxBytes: null })
  await run()
  expect(await daysIn('requests')).toEqual([0])
  expect(await daysIn('metric_points')).toEqual([10, 0])
})

/** What each project still has, as one line for every row */
async function rowsIn(table: StoredTable | 'error_groups') {
  const rows = await db.clickhouse.client.query({
    query: `SELECT if(project_id = {project: UUID}, 'imported', 'other') AS whose, count() AS rows FROM ${table} GROUP BY whose`,
    query_params: { project: PROJECT },
    format: 'JSONEachRow',
  })
  const counted = await rows.json<{ whose: string; rows: number }>()
  return counted.map(({ whose, rows }) => `${rows} ${whose}`).toSorted()
}

test('telemetry of an imported project stays as long as new telemetry, and other projects lose theirs as before', async () => {
  await store([400, 100, 0])
  await store([400, 200, 100, 0], crypto.randomUUID())
  await db.postgres.insert(schema.telemetryImport).values({ projects: [PROJECT] })
  await run()
  for (const table of [...DAILY, 'request_stats_1m', 'error_groups'] as const)
    expect([table, ...(await rowsIn(table))]).toEqual([table, '1 other', '3 imported'])

  await db.postgres.update(schema.telemetryImport).set({ importedAt: new Date(NOW - 91 * DAY_MS) })
  await run()
  for (const table of [...DAILY, 'request_stats_1m', 'error_groups'] as const)
    expect([table, ...(await rowsIn(table))]).toEqual([table, '1 imported', '1 other'])
})

test('the chat about a request goes with its details, and the one about an issue stays', async () => {
  const { project } = await createTestProject(db.postgres)
  const issue = await storeErrorIssue(db.postgres, { projectId: project.id, fingerprint: 'f' })
  const ask = (text: string, daysAgo: number, subject: { issueId: string } | { traceId: string }) =>
    db.postgres.insert(schema.chatQuestion).values({
      projectId: project.id,
      ...subject,
      text,
      provider: 'openai',
      model: 'test',
      evidence: [],
      createdAt: new Date(NOW - daysAgo * DAY_MS),
    })
  const left = async () =>
    (await db.postgres.query.chatQuestion.findMany({ orderBy: { text: 'asc' } })).map(({ text }) => text)
  await ask('about an issue', 100, { issueId: issue.id })
  await ask('about a new request', 1, { traceId: 'a' })
  await ask('about an old request', 100, { traceId: 'b' })

  await db.postgres.insert(schema.telemetryImport).values({ projects: [project.id] })
  await run()
  expect(await left()).toHaveLength(3)

  await db.postgres.delete(schema.telemetryImport)
  await run()
  expect(await left()).toEqual(['about a new request', 'about an issue'])
})

test('above the size limit, the oldest day goes from every table, and what was used stays counted', async () => {
  await store([6, 5, 4, 0])
  const used = await usageByDay(db.clickhouse, [PROJECT])
  await saveRetention(db.postgres, {
    ...DEFAULT_RETENTION,
    maxBytes: sizeOf(await storedParts(db.clickhouse)) - 1,
  })
  await run()
  for (const table of DAILY) expect(await daysIn(table)).toEqual([5, 4, 0])
  expect(await usageByDay(db.clickhouse, [PROJECT])).toEqual(used)
})

test('today stays, also when it is larger than the limit', async () => {
  await store([2, 0])
  await saveRetention(db.postgres, { ...DEFAULT_RETENTION, maxBytes: 1 })
  await run()
  for (const table of DAILY) expect(await daysIn(table)).toEqual([0])
})

test('an error that has not happened for long is forgotten, and one that came back keeps when it began', async () => {
  const fail = (fn: string, ago: number) =>
    storeTraces(db.clickhouse, PROJECT, [
      [
        requestSpan({
          startMs: NOW - ago * DAY_MS,
          durationMs: 0,
          failed: true,
          exceptions: [exceptionIn(fn)],
        }),
      ],
    ])
  await fail('gone', 95)
  await fail('back', 95)
  await fail('back', 1)
  await run()
  const groups = await selectErrorGroups(db.clickhouse.query).where('project_id', 'eq', PROJECT).execute()
  expect(groups.map(({ first_seen, last_seen }) => [first_seen, last_seen])).toEqual([
    [NOW - 95 * DAY_MS, NOW - DAY_MS],
  ])
})

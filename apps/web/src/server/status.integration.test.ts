import { afterAll, beforeAll, beforeEach, expect, setSystemTime, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import { JobNameSchema, type LateJob } from '@vittas/contracts'
import { addJobs, saveFailure, saveSuccess, schema } from '@vittas/postgres'
import { createTestDatabases, createTestOrganization } from '@vittas/testing'
import { eq } from 'drizzle-orm'
import { createTestApp, signUp } from './test-app'

/* What Vittas says about itself, to a monitor outside and to the people who look at its pages */

const MINUTE = 60_000
const NOW = Date.UTC(2027, 0, 1, 14)
const JOBS = JobNameSchema.options

let db: Awaited<ReturnType<typeof createTestDatabases>>
let cookie = ''

beforeAll(async () => {
  db = await createTestDatabases()
  cookie = await signUp(createTestApp(db))
})
beforeEach(async () => {
  setSystemTime(NOW)
  await db.postgres.delete(schema.jobRun)
  await db.postgres.update(schema.user).set({ isOperator: true })
})
afterAll(async () => {
  setSystemTime()
  await db.drop()
})

/** A web app that starts now, so nothing is remembered from the test before */
const start = (databases = db) =>
  treaty(createTestApp(databases), { headers: { cookie }, parseDate: false }).api

/** The last time that all jobs ended well, after which they have 3 minutes */
const succeed = (at: number) =>
  Promise.all(
    JOBS.map((job) =>
      saveSuccess(db.postgres, { job, succeededAt: new Date(at), lateAt: new Date(at + 3 * MINUTE) }),
    ),
  )

test('all is well while every job is on time', async () => {
  await succeed(NOW)
  const api = start()
  expect(await api.health.get()).toMatchObject({ status: 200, data: { failing: [] } })
  expect((await api.status.get()).data).toEqual({ late: [], isDiskFull: false })
})

test('a worker that is down is told to monitors and pages, with the moment since when nothing was checked', async () => {
  await succeed(NOW - 4 * MINUTE)
  // One that runs every hour is not late by itself yet, but nobody will do it
  await db.postgres
    .update(schema.jobRun)
    .set({ lateAt: new Date(NOW + 60 * MINUTE) })
    .where(eq(schema.jobRun.job, 'forget-expired-shares'))
  const api = start()
  expect(await api.health.get()).toMatchObject({ status: 503, error: { value: { failing: ['worker'] } } })
  const { late } = (await api.status.get()).data!
  expect(late).toEqual(JOBS.map((job) => ({ job, since: NOW - 4 * MINUTE, error: null })))
  expect((await api.live.get()).status).toBe(200)
})

test('a job that keeps failing is late, and only the person who installed Vittas reads why', async () => {
  await succeed(NOW)
  const job = 'evaluate-alerts'
  await db.postgres
    .update(schema.jobRun)
    .set({ succeededAt: new Date(NOW - 9 * MINUTE), lateAt: new Date(NOW - MINUTE) })
    .where(eq(schema.jobRun.job, job))
  await saveFailure(db.postgres, job, 'The table is gone')
  const late: LateJob = { job, since: NOW - 9 * MINUTE, error: 'The table is gone' }
  expect((await start().status.get()).data!.late).toEqual([late])

  await createTestOrganization(db.postgres)
  await db.postgres
    .update(schema.user)
    .set({ isOperator: false })
    .where(eq(schema.user.email, 'dev@example.com'))
  expect((await start().status.get()).data!.late).toEqual([{ ...late, error: null }])
})

test('a worker that never started is missed after a minute, and one that just did has its time', async () => {
  const api = start()
  expect((await api.health.get()).status).toBe(200)
  setSystemTime(NOW + 2 * MINUTE)
  expect((await api.status.get()).data!.late).toEqual(JOBS.map((job) => ({ job, since: null, error: null })))

  await addJobs(
    db.postgres,
    JOBS.map((job) => ({ job, lateAt: new Date(NOW + 5 * MINUTE) })),
  )
  setSystemTime(NOW + 3 * MINUTE)
  expect((await api.health.get()).status).toBe(200)
})

test('a table that ClickHouse cannot open is told, although the server answers', async () => {
  await succeed(NOW)
  const other = await createTestDatabases()
  await other.clickhouse.client.command({ query: 'DROP TABLE logs' })
  const { error } = await start({ ...db, clickhouse: other.clickhouse }).health.get()
  expect(error).toMatchObject({ status: 503, value: { failing: ['clickhouse'] } })
  await other.drop()
})

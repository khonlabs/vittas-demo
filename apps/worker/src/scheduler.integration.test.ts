import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { readJobRuns, schema } from '@vittas/postgres'
import { createLogger } from '@vittas/runtime'
import { createTestDatabases } from '@vittas/testing'
import type { Job } from './job'
import { startScheduler } from './scheduler'

let db: Awaited<ReturnType<typeof createTestDatabases>>
let scheduler: ReturnType<typeof startScheduler> | undefined
beforeAll(async () => {
  db = await createTestDatabases()
})
beforeEach(() => db.postgres.delete(schema.jobRun))
afterEach(() => scheduler?.stop())
afterAll(() => db.drop())

let restarts = 0
function start(...jobs: Job[]) {
  restarts = 0
  scheduler = startScheduler(
    jobs,
    { ...db, log: createLogger('test') },
    { restart: () => restarts++, watchEveryMs: 5 },
  )
  return scheduler
}

async function runOf(job: Job) {
  const runs = await readJobRuns(db.postgres)
  return runs.find((run) => run.job === job.name)
}
async function until(isTrue: () => unknown) {
  while (!(await isTrue())) await Bun.sleep(5)
}

test('saves when a job ended well, and why it failed after that', async () => {
  let isBroken = false
  const job: Job = {
    name: 'evaluate-alerts',
    everyMs: 5,
    async run() {
      if (isBroken) throw new Error('Failed query', { cause: new Error('The table is gone') })
    },
  }
  start(job)
  await until(async () => (await runOf(job))?.succeededAt)
  const well = (await runOf(job))!
  expect(well.error).toBeNull()
  expect(well.lateAt.getTime()).toBeGreaterThan(well.succeededAt!.getTime() + 3 * 60_000)

  isBroken = true
  await until(async () => (await runOf(job))!.error)
  expect(await runOf(job)).toEqual({ ...well, error: 'The table is gone' })

  isBroken = false
  await until(async () => !(await runOf(job))!.error)
})

test('a job that fails is late after a while, and a new worker does not put that off', async () => {
  const job: Job = {
    name: 'detect-issues',
    everyMs: 1,
    takesMs: 20,
    run: () => Promise.reject(new Error('No answer')),
  }
  expect(start(job).late()).toBeEmpty()
  await until(() => scheduler!.late().length > 0)
  expect(scheduler!.late()).toEqual(['detect-issues'])
  const before = (await runOf(job))!
  expect(before.succeededAt).toBeNull()
  await scheduler!.stop()

  start(job)
  await until(async () => (await runOf(job))!.error)
  expect((await runOf(job))!.lateAt).toEqual(before.lateAt)
})

test('the worker starts again when a run hangs, but not when a long one goes on with its work', async () => {
  let hangs = false
  let isOver = false
  start({
    name: 'check-uptime',
    everyMs: 1,
    takesMs: 20,
    async run({ doneUntil }) {
      while (!isOver) {
        await Bun.sleep(5)
        if (!hangs) doneUntil(Date.now())
      }
    },
  })
  await Bun.sleep(300)
  expect(restarts).toBe(0)
  hangs = true
  await until(() => restarts > 0)
  isOver = true
})

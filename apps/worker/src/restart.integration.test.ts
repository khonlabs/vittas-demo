import { afterEach, beforeEach, expect, test } from 'bun:test'
import { join } from 'node:path'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject, requestSpan, storeTraces } from '@vittas/testing'
import { evaluateAlerts } from './jobs/evaluate-alerts'
import { testContext } from './test-context'

/* What a new worker does with an alert that the last one could not finish */

const { alertRule, alertRuleDestination, delivery: deliveries, destination } = schema

const MINUTE = 60_000

let db: Awaited<ReturnType<typeof createTestDatabases>>
let workers: Bun.Subprocess[]
let project: { id: string; organizationId: string }
let received: { id: string; body: string }[]
/** Another room in the chat, which answers at once */
let receivedElsewhere: number
/** The receiver has the message but does not answer until released */
let answer: PromiseWithResolvers<void>
let receiver: ReturnType<typeof startReceiver>

const startReceiver = () =>
  Bun.serve({
    port: 0,
    async fetch(request) {
      if (request.url.endsWith('/elsewhere')) {
        receivedElsewhere++
        return new Response('ok')
      }
      received.push({ id: request.headers.get('webhook-id')!, body: await request.text() })
      await answer.promise
      return new Response('ok')
    },
  })

function startWorker() {
  const worker = Bun.spawn(['bun', join(import.meta.dir, 'main.ts')], {
    env: { ...process.env, ...db.env },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  workers.push(worker)
  return worker
}

async function until<T>(check: () => T | Promise<T>): Promise<NonNullable<T>> {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await Bun.sleep(10)
  }
  throw new Error('Waited too long')
}

/** A rule that is broken by the requests of `beforeEach`, and sends to this path of the receiver */
async function createRule(name: string, path = '') {
  const { id: projectId, organizationId } = project
  const [rule] = await db.postgres
    .insert(alertRule)
    .values({
      organizationId,
      projectId,
      name,
      condition: { metric: 'errorRate', environment: null, routeId: null, threshold: 5, windowMinutes: 15 },
      watchingSince: new Date(Date.now() - 5 * MINUTE),
    })
    .returning()
  const [webhook] = await db.postgres
    .insert(destination)
    .values({ organizationId, kind: 'webhook', name, target: `${receiver.url}${path}` })
    .returning()
  await db.postgres.insert(alertRuleDestination).values({ ruleId: rule!.id, destinationId: webhook!.id })
}

/** The message of the first rule */
const delivery = () => db.postgres.query.delivery.findFirst({ orderBy: { id: 'asc' } })
const sent = () => until(async () => (await delivery())?.status === 'sent')

/** Waits until the new worker has evaluated every rule and sent every message that was due. The message of a second rule shows it. */
async function startNextWorker() {
  await createRule('Elsewhere', 'elsewhere')
  startWorker()
  await until(() => receivedElsewhere)
}

beforeEach(async () => {
  db = await createTestDatabases()
  workers = []
  received = []
  receivedElsewhere = 0
  answer = Promise.withResolvers()
  receiver = startReceiver()
  project = (await createTestProject(db.postgres, 'Shop')).project
  await storeTraces(
    db.clickhouse,
    project.id,
    Array.from({ length: 50 }, () => [requestSpan({ startMs: Date.now() - 2 * MINUTE, failed: true })]),
  )
  await createRule('Failing often')
})
afterEach(async () => {
  for (const worker of workers) worker.kill('SIGKILL')
  await Promise.all(workers.map((worker) => worker.exited))
  await receiver.stop(true)
  await db.drop()
})

test('an alert that was found but not sent is sent once by the next worker', async () => {
  answer.resolve()
  await evaluateAlerts.run(testContext(db))
  expect(await delivery()).toMatchObject({ status: 'pending', attempts: 0 })

  await startNextWorker()
  await sent()
  expect(received).toHaveLength(1)
}, 60_000)

test('told to stop while sending, it waits for the result, so the new worker does not send again', async () => {
  const first = startWorker()
  await until(() => received.length)
  first.kill('SIGTERM')
  await Bun.sleep(200)
  expect(first.exitCode).toBeNull()
  answer.resolve()
  expect(await first.exited).toBe(0)
  expect(await delivery()).toMatchObject({ status: 'sent', attempts: 1 })

  await startNextWorker()
  expect(received).toHaveLength(1)
}, 60_000)

test('killed while waiting for the answer, it sends again with the same id and body so the receiver can drop the duplicate', async () => {
  const first = startWorker()
  await until(() => received.length)
  first.kill('SIGKILL')
  await first.exited
  answer.resolve()

  await startNextWorker()
  // Not sent again until the old worker has certainly stopped
  expect(received).toHaveLength(1)
  await db.postgres.update(deliveries).set({ nextAttemptAt: new Date() })
  await sent()
  expect(received).toHaveLength(2)
  expect(received[1]).toEqual(received[0]!)
}, 60_000)

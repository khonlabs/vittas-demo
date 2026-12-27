import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Job, Queue, Worker } from 'bullmq'
import { traceJob, traceQueue } from '../src'
import { recordSpans } from './recorder'

/** Run `bun run infra` first */
const settings = { connection: { url: 'redis://localhost:6379' }, prefix: `test-${crypto.randomUUID()}` }

const recorder = recordSpans()
const receipts = traceQueue(new Queue('receipts', settings))
let worker: Worker
const done = Promise.withResolvers<void>()

beforeAll(() => {
  const send = traceJob('send receipt', async (_: Job<{ to: string }>) => {
    await Bun.sleep(2)
  })
  worker = new Worker('receipts', send, settings)
  worker.on('completed', () => done.resolve())
})
afterAll(async () => {
  await worker.close()
  await receipts.obliterate({ force: true })
  await receipts.close()
  recorder.stop()
})

test('a job from a queue continues the trace of the request that added it, and says what it is', async () => {
  const spans = await recorder.inRequest(async () => {
    await receipts.add('welcome', { to: 'my secret' })
    await done.promise
  })
  const added = spans.find((span) => span.name.startsWith('add'))!
  const job = spans.find((span) => span.name === 'send receipt')!
  expect(job.parentSpanContext?.spanId).toBe(added.spanContext().spanId)
  expect(job.attributes).toMatchObject({
    'fw.layer': 'job',
    'messaging.system': 'bullmq',
    'messaging.destination.name': 'receipts',
    'bullmq.job.name': 'welcome',
    'bullmq.job.attempt': 1,
  })
  expect(JSON.stringify(spans.map((span) => span.attributes))).not.toContain('my secret')
})

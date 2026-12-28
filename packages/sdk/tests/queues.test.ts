import { expect, test } from 'bun:test'
import { describeQueueJob } from '../src/queues'

const waited = (job: object) => {
  const ms = describeQueueJob({ queueName: 'mail', timestamp: Date.now() - 500, ...job }).attributes[
    'bullmq.job.waited_ms'
  ]
  return ms === undefined ? undefined : Math.round(ms / 100) * 100
}

test.each([
  ['a job that ran as soon as there was a worker', {}, 500],
  ['a job with a delay, which the app asked for', { opts: { delay: 300 } }, 200],
  ['a second attempt, because the first one is in that time too', { attemptsMade: 1 }, undefined],
  ['a job that put itself off', { attemptsStarted: 2 }, undefined],
])('how long a job waited for a worker: %s', (_, job, ms) => {
  expect(waited(job)).toBe(ms)
})

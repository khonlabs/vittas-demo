import { setTimeout as sleep } from 'node:timers/promises'
import type { Job, JobContext } from './job'

/** Runs each job in a loop without overlapping itself. A failed job does not stop the others and is tried again next time. */
export function startScheduler(jobs: Job[], resources: Omit<JobContext, 'signal'>) {
  const stopping = new AbortController()
  const { signal } = stopping
  const context: JobContext = { ...resources, signal }

  async function loop(job: Job) {
    while (!signal.aborted) {
      try {
        await job.run(context)
      } catch (error) {
        // Stopping interrupts jobs that wait for something. The next worker continues.
        if (!signal.aborted) context.log.error('Background job failed', { job: job.name, error })
      }
      // Shutting down while resting ends the wait at once
      await sleep(job.everyMs, null, { signal }).catch(() => {})
    }
  }

  const running = Promise.all(jobs.map(loop))
  return {
    async stop() {
      stopping.abort()
      await running
    },
  }
}

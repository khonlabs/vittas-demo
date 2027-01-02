import type { JobName } from '@vittas/contracts'
import { eq } from 'drizzle-orm'
import type { Database } from './client'
import { jobRun } from './schema'

/** When a job ended well, and when it is late if that doesn't happen again */
type Success = { job: JobName; succeededAt: Date; lateAt: Date }

/** A new worker starts. What an earlier one left stays, or a worker that starts again and again would never count as late. */
export async function addJobs(db: Database, jobs: Pick<Success, 'job' | 'lateAt'>[]) {
  await db.insert(jobRun).values(jobs).onConflictDoNothing()
}

export async function saveSuccess(db: Database, { job, ...times }: Success) {
  const values = { ...times, error: null }
  await db
    .insert(jobRun)
    .values({ job, ...values })
    .onConflictDoUpdate({ target: jobRun.job, set: values })
}

export async function saveFailure(db: Database, job: JobName, error: string) {
  await db.update(jobRun).set({ error }).where(eq(jobRun.job, job))
}

export const readJobRuns = (db: Database) => db.select().from(jobRun)

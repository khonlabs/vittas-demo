import { setTimeout as sleep } from 'node:timers/promises'
import { addJobs, saveFailure, saveSuccess } from '@vittas/postgres'
import type { Job, Resources } from './job'

const TAKES_MS = 3 * 60_000
/** A run that takes this many times longer than it may will never end */
const HANGS_AFTER = 5
/** Some jobs run every second, and PostgreSQL writes every change to the disk */
const SAVE_EVERY_MS = 30_000
const ERROR_MAX = 300

type Options = {
  /** Only a new process gets rid of something that hangs. Docker starts it again. */
  restart?: () => void
  /** How often to look for a job that hangs */
  watchEveryMs?: number
}

/** The one that says what is wrong, such as what PostgreSQL said about a query */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error).slice(0, ERROR_MAX)
  return error.cause instanceof Error ? reasonOf(error.cause) : error.message.slice(0, ERROR_MAX)
}

/**
 * Runs each job in a loop without overlapping itself. A failed job does not stop the others and is tried again next time.
 * When each one last ended well is in PostgreSQL, for the web app to tell.
 */
export function startScheduler(
  jobs: Job[],
  resources: Resources,
  { restart = () => process.exit(1), watchEveryMs = 10_000 }: Options = {},
) {
  const { postgres, log } = resources
  const stopping = new AbortController()
  const { signal } = stopping

  const loops = jobs.map((job) => {
    const takesMs = job.takesMs ?? TAKES_MS
    let doneUntil = Date.now()
    /** Null while the job rests */
    let runningSince: number | null = null
    let saved = { at: 0, hasFailed: false }

    const lateAt = () => doneUntil + job.everyMs + takesMs

    /** The log already has why a job failed, and when PostgreSQL is down, this has nothing to add to it */
    async function save(hasFailed: boolean, write: () => Promise<void>) {
      const now = Date.now()
      if (saved.hasFailed === hasFailed && now - saved.at < SAVE_EVERY_MS) return
      saved = { at: now, hasFailed }
      await write().catch(() => (saved.at = 0))
    }
    const succeed = (at: number) => {
      doneUntil = at
      return save(false, () =>
        saveSuccess(postgres, {
          job: job.name,
          succeededAt: new Date(at),
          lateAt: new Date(lateAt() + SAVE_EVERY_MS),
        }),
      )
    }

    async function loop() {
      while (!signal.aborted) {
        runningSince = Date.now()
        try {
          await job.run({ ...resources, signal, doneUntil: succeed })
          await succeed(Date.now())
        } catch (error) {
          // Stopping interrupts jobs that wait for something. The next worker continues.
          if (!signal.aborted) {
            log.error('Background job failed', { job: job.name, error })
            await save(true, () => saveFailure(postgres, job.name, reasonOf(error)))
          }
        }
        runningSince = null
        // Shutting down while resting ends the wait at once
        await sleep(job.everyMs, null, { signal }).catch(() => {})
      }
    }

    return {
      job,
      loop,
      lateAt,
      hangs: () =>
        runningSince !== null && Date.now() - Math.max(runningSince, doneUntil) > HANGS_AFTER * takesMs,
    }
  })

  const added = addJobs(
    postgres,
    loops.map(({ job, lateAt }) => ({ job: job.name, lateAt: new Date(lateAt()) })),
  ).catch((error) => log.warn('Could not save which jobs there are', { error }))
  const running = added.then(() => Promise.all(loops.map(({ loop }) => loop())))

  const watch = setInterval(() => {
    const hanging = loops.filter(({ hangs }) => hangs()).map(({ job }) => job.name)
    if (hanging.length === 0) return
    log.error('A background job hangs, so the worker starts again', { jobs: hanging })
    restart()
  }, watchEveryMs)

  return {
    /** The jobs that should have ended well again by now */
    late: () => loops.filter(({ lateAt }) => Date.now() > lateAt()).map(({ job }) => job.name),
    async stop() {
      clearInterval(watch)
      stopping.abort()
      await running
    },
  }
}

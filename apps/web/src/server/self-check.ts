import { setTimeout as sleep } from 'node:timers/promises'
import { type ClickHouse, diskOf, openEveryTable } from '@vittas/clickhouse'
import { type Health, JobNameSchema, type LateJob } from '@vittas/contracts'
import { type Database, readJobRuns } from '@vittas/postgres'
import type { Logger } from '@vittas/runtime'

/** Anyone can ask, and many tabs do, so the databases hear it once in a while */
const KNOWN_FOR_MS = 5_000
/** Monitors wait about 10 seconds for an answer */
const TIMEOUT_MS = 5_000
/** Some job ends well every few seconds. When none has for this long, the worker is down, and nobody does the slower ones either. */
const DOWN_AFTER_MS = 3 * 60_000
/** How long a worker that starts for the first time has to save its jobs */
const FIRST_START_MS = 60_000

/** Fails when the answer takes too long */
const inTime = <T>(answer: Promise<T>) =>
  Promise.race([
    answer,
    sleep(TIMEOUT_MS, null, { ref: false }).then(() => Promise.reject(new Error('No answer in time'))),
  ])

type SelfCheckOptions = { postgres: Database; clickhouse: ClickHouse; log: Logger }

/** What doesn't work in Vittas itself */
export type Trouble = { late: LateJob[]; isDiskFull: boolean; failing: Health['failing'] }
export type SelfCheck = () => Promise<Trouble>

/** Whether Vittas itself works. Without it, no page can say that an app is fine. */
export function createSelfCheck({ postgres, clickhouse, log }: SelfCheckOptions): SelfCheck {
  const startedAt = Date.now()

  async function lateJobs(): Promise<LateJob[]> {
    const now = Date.now()
    const runs = (await readJobRuns(postgres)).map(({ succeededAt, lateAt, ...run }) => ({
      ...run,
      since: succeededAt?.getTime() ?? null,
      lateAt: lateAt.getTime(),
    }))
    const lastSuccess = Math.max(...runs.map(({ since }) => since ?? 0))
    const isDown = lastSuccess > 0 && now - lastSuccess > DOWN_AFTER_MS
    return JobNameSchema.options.flatMap((job) => {
      const run = runs.find((run) => run.job === job)
      const { lateAt, since, error } = run ?? { lateAt: startedAt + FIRST_START_MS, since: null, error: null }
      return isDown || now > lateAt ? [{ job, since, error }] : []
    })
  }

  async function look(): Promise<Trouble> {
    const [late, tables, disk] = await Promise.allSettled([
      inTime(lateJobs()),
      inTime(openEveryTable(clickhouse)),
      inTime(diskOf(clickhouse)),
    ])
    const isDiskFull = disk.status === 'fulfilled' && disk.value.freeBytes < disk.value.stopBytes
    const failing: Health['failing'] = []
    if (late.status === 'rejected') failing.push('postgres')
    if (tables.status === 'rejected' || disk.status === 'rejected') failing.push('clickhouse')
    if (isDiskFull) failing.push('disk')
    if (late.status === 'fulfilled' && late.value.length > 0) failing.push('worker')
    for (const answer of [late, tables, disk])
      if (answer.status === 'rejected') log.error('A database does not work', { error: answer.reason })
    return { late: late.status === 'fulfilled' ? late.value : [], isDiskFull, failing }
  }

  let known: { until: number; answer: Promise<Trouble> } | undefined
  return () => {
    if (!known || known.until < Date.now()) known = { until: Date.now() + KNOWN_FOR_MS, answer: look() }
    return known.answer
  }
}

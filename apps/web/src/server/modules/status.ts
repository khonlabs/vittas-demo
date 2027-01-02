import { setTimeout as sleep } from 'node:timers/promises'
import { diskOf, openEveryTable } from '@vittas/clickhouse'
import { type Health, HealthSchema, JobNameSchema, type LateJob, StatusSchema } from '@vittas/contracts'
import { readJobRuns } from '@vittas/postgres'
import { Elysia } from 'elysia'
import type { Context } from '../context'
import { guards } from '../guards'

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

/** Whether Vittas itself works. `/live` is for Docker, `/health` for a monitor, and `/status` for the pages. */
export const status = (context: Context) => {
  const { postgres, clickhouse, log } = context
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

  async function look() {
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
  let known: { until: number; answer: ReturnType<typeof look> } | undefined
  const lookOnce = () => {
    if (!known || known.until < Date.now()) known = { until: Date.now() + KNOWN_FOR_MS, answer: look() }
    return known.answer
  }

  return (
    new Elysia({ name: 'status' })
      .use(guards(context))
      // Says nothing about the databases. Proxies take away a container that Docker calls unhealthy, and with it the page that says what is wrong.
      .get('/live', () => ({}))
      .get('/health', { response: { 200: HealthSchema, 503: HealthSchema } }, async ({ status }) => {
        const { failing } = await lookOnce()
        return status(failing.length > 0 ? 503 : 200, { failing })
      })
      .get('/status', { user: true, response: StatusSchema }, async ({ user }) => {
        const { late, isDiskFull } = await lookOnce()
        // Errors can name what belongs to others
        return { isDiskFull, late: user.isOperator ? late : late.map((job) => ({ ...job, error: null })) }
      })
  )
}

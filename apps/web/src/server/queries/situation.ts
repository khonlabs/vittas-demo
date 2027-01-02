import { type ClickHouse, type CountedProject, instant, isCounted, rawAs } from '@vittas/clickhouse'
import type { JobName, ScopeQuery, Situation } from '@vittas/contracts'
import {
  isSilent,
  LATEST_MS,
  type Signs,
  silenceToCompare,
  situationOf,
  USUAL_DAYS,
  type WorkNow,
} from '@vittas/core'
import type { schema } from '@vittas/postgres'
import type { Context } from '../context'
import type { Trouble } from '../self-check'
import { countFiring } from './alerts'
import { insightsOf } from './insights'
import { countOpen } from './issues'
import { WORK } from './requests'
import { addressesOf } from './uptime'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** Long enough to still know the days before a silence of four weeks */
const KNOWN_MS = (USUAL_DAYS + 28) * DAY

type Part = Pick<ScopeQuery, 'environment' | 'service'>
type Project = CountedProject & Pick<typeof schema.project.$inferSelect, 'sample'>

/** What has to run before Vittas can say that nothing is wrong */
const LOOKING: JobName[] = [
  'group-errors',
  'detect-issues',
  'detect-deployments',
  'check-uptime',
  'evaluate-alerts',
]

/**
 * The counts per minute of what the overview counts: what enters the system, or every call to the selected service.
 * They are enough to judge a project, and reading weeks of them is quick.
 */
function countsOf(
  { query }: ClickHouse,
  { id, healthCheckPaths }: CountedProject,
  { environment, service }: Part,
  from: number,
) {
  let rows = query
    .table('request_stats_1m')
    .where('project_id', 'eq', id)
    .where('minute', 'gte', instant(from))
    .where(isCounted(healthCheckPaths))
  if (environment) rows = rows.where('environment', 'eq', environment)
  return service ? rows.where('service', 'eq', service) : rows.where('is_root', 'eq', true)
}

const TOTAL = rawAs<number, 'total'>('sum(requests)', 'total')
const SECONDS = 'toUnixTimestamp(minute)'

/** What came in at this time of day on each earlier day, while one kind of work is silent now. Days from before the project are left out. */
async function earlierDaysOf(
  clickhouse: ClickHouse,
  project: CountedProject,
  part: Part,
  { work, firstAt, lastAt }: Pick<WorkNow, 'work' | 'lastAt'> & { firstAt: number },
  now: number,
): Promise<WorkNow['earlier']> {
  const { lengthMs, fromDaysAgo } = silenceToCompare(lastAt, now)
  const ago = `(${Math.floor(now / 1000)} - ${SECONDS})`
  const found = await countsOf(clickhouse, project, part, now - (fromDaysAgo + USUAL_DAYS) * DAY)
    .where('method', work === 'jobs' ? 'eq' : 'neq', 'JOB')
    .where((is) => is.raw(`modulo(${ago}, ${DAY / 1000}) < ${Math.floor(lengthMs / 1000)}`))
    .select([rawAs<number, 'days_ago'>(`intDiv(${ago}, ${DAY / 1000})`, 'days_ago'), TOTAL])
    .groupBy('days_ago')
    .execute()
  const countOn = new Map(found.map((row) => [row.days_ago, row.total]))
  const known = Math.floor((now - lengthMs - firstAt) / DAY) - fromDaysAgo + 1
  return Array.from({ length: Math.min(USUAL_DAYS, Math.max(0, known)) }, (_, index) => {
    const daysAgo = fromDaysAgo + index
    return { daysAgo, count: countOn.get(daysAgo) ?? 0 }
  })
}

/** The requests and the jobs of the last hour, each only when the project had any in the last weeks */
async function workNow(
  clickhouse: ClickHouse,
  project: CountedProject,
  part: Part,
  now: number,
): Promise<WorkNow[]> {
  const [latest, known] = await Promise.all([
    countsOf(clickhouse, project, part, now - LATEST_MS)
      .select([
        WORK,
        rawAs<number, 'at'>(SECONDS, 'at'),
        TOTAL,
        rawAs<number, 'failed'>('sum(failures)', 'failed'),
      ])
      .groupBy(['work', 'at'])
      .orderBy('at')
      .execute(),
    countsOf(clickhouse, project, part, now - KNOWN_MS)
      .select([
        WORK,
        rawAs<number, 'first_at'>(`min(${SECONDS})`, 'first_at'),
        rawAs<number, 'last_at'>(`max(${SECONDS})`, 'last_at'),
      ])
      .groupBy('work')
      .execute(),
  ])
  return Promise.all(
    known.map(async ({ work, first_at, last_at }) => {
      const seen = { work, firstAt: first_at * 1000, lastAt: last_at * 1000 }
      return {
        work,
        lastAt: seen.lastAt,
        latest: latest
          .filter((row) => row.work === work)
          .map((row) => ({ ts: row.at * 1000, count: row.total, failures: row.failed })),
        earlier: isSilent(seen, now) ? await earlierDaysOf(clickhouse, project, part, seen, now) : [],
      }
    }),
  )
}

/** Why Vittas itself can't say how an app is doing. A full disk comes first, because it also makes jobs fail. */
function uncheckedOf({ late, isDiskFull }: Trouble, work: WorkNow[]): Signs['unchecked'] {
  if (isDiskFull) return { why: 'disk', since: Math.max(0, ...work.map(({ lastAt }) => lastAt)) || null }
  const since = late.filter(({ job }) => LOOKING.includes(job)).map((job) => job.since ?? 0)
  if (since.length === 0) return null
  // The jobs run at different times. The last one that ended well is when the worker was last there.
  if (since.length === LOOKING.length) return { why: 'stopped', since: Math.max(...since) || null }
  return { why: 'behind', since: Math.min(...since) || null }
}

type Stores = Pick<Context, 'clickhouse' | 'postgres' | 'selfCheck'>

/** Everything that says how a project, one of its environments or one of its services is doing right now */
export async function signsOf(
  { clickhouse, postgres, selfCheck }: Stores,
  project: Project,
  part: Part,
  now: number,
): Promise<Signs> {
  const [trouble, work, { outages, unknownSince }, insights, issues, firing] = await Promise.all([
    selfCheck(),
    workNow(clickhouse, project, part, now),
    addressesOf(postgres, project.id, now),
    insightsOf({ clickhouse, postgres }, project, part),
    countOpen(postgres, project.id, part),
    countFiring(postgres, project.id, part.environment),
  ])
  return {
    outages,
    work,
    isSample: project.sample !== null,
    insights,
    issues,
    firing,
    // The worker runs, and still could not tell how an address is
    unchecked:
      uncheckedOf(trouble, work) ?? (unknownSince === null ? null : { why: 'offline', since: unknownSince }),
  }
}

/** The one thing to say about it. Every page and every assistant gets the same answer. */
export async function situationNow(stores: Stores, project: Project, part: Part): Promise<Situation> {
  const now = Date.now()
  return situationOf(await signsOf(stores, project, part, now), now)
}

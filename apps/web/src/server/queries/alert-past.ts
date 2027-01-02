import { type AlertStores, latestMinute, measureDown, measureLevel, measureTraffic } from '@vittas/alerts'
import type { CountedProject } from '@vittas/clickhouse'
import type {
  AlertCondition,
  AlertPast,
  AlertPreview,
  AlertRule,
  IssueCondition,
  LevelCondition,
  ToldIssue,
} from '@vittas/contracts'
import { incidentsOf, isAbout, isHarmless } from '@vittas/core'
import { type Database, schema } from '@vittas/postgres'
import { and, desc, eq, gte, isNotNull, sql } from 'drizzle-orm'

const { alertIssue, issue } = schema

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** Nobody can go through more than this one by one */
const LISTED = 500

/**
 * How many minutes there are between two points of the chart. An address can be down for a single minute, and the
 * incident below the chart says so. The others don't need every minute to show when the limit was passed.
 */
const chartStep = ({ metric }: LevelCondition) => (metric === 'down' ? 1 : 5)

type Chart = Pick<AlertPast, 'series' | 'current'>

/** The values of the last 24 hours, and the latest one. Points sit on clock times, so the line doesn't shift on every refresh. */
async function chartOfLevel(
  stores: AlertStores,
  project: CountedProject,
  condition: LevelCondition,
  now: number,
): Promise<Chart> {
  const stepMinutes = chartStep(condition)
  const to = latestMinute(condition, now)
  const lastStep = Math.floor(to / (stepMinutes * MINUTE)) * stepMinutes * MINUTE
  const [points, [latest]] = await Promise.all([
    measureLevel(stores, project, condition, { from: lastStep - DAY, to: lastStep, stepMinutes }),
    measureLevel(stores, project, condition, { from: to, to, stepMinutes: 1 }),
  ])
  return {
    series: (to > lastStep ? [...points, latest!] : points).map(({ ts, reading }) => ({
      ts,
      value: reading?.value ?? null,
    })),
    current: latest!.reading,
  }
}

/** The incidents of the last 24 hours, newest first. Every address that was down has its own, as in the worker. */
async function incidentsIn(
  stores: AlertStores,
  project: CountedProject,
  condition: LevelCondition,
  now: number,
) {
  const to = latestMinute(condition, now)
  const range = { from: to - DAY, to, stepMinutes: 1 }
  const watched =
    condition.metric === 'down'
      ? [...(await measureDown(stores, project.id, range)).values()]
      : [await measureTraffic(stores, project, condition, range)]
  return watched.flatMap((points) => incidentsOf(points)).toSorted((a, b) => b.start - a.start)
}

/** The start of the first of 24 hours on the clock. The last one is still running. */
const firstHour = (now: number) => Math.floor(now / HOUR) * HOUR - DAY + HOUR

/** The same moment as `startedAt` of core */
const startedAt = sql<Date>`coalesce(${issue.worsenedAt}, ${issue.reopenedAt}, ${issue.firstSeenAt})`.mapWith(
  issue.firstSeenAt,
)

const toToldIssue = ({ id, kind, fingerprint, title, at }: Omit<ToldIssue, 'at'> & { at: Date }) => ({
  id,
  kind,
  fingerprint,
  title,
  at: at.getTime(),
})

/** What was new in a project and the rule is about, newest first */
async function newIssues(
  postgres: Database,
  projectId: string,
  condition: IssueCondition,
  now: number,
): Promise<ToldIssue[]> {
  const { id, kind, fingerprint, title, environment, routeId, impact } = issue
  const found = await postgres
    .select({ id, kind, fingerprint, title, environment, routeId, impact, at: startedAt })
    .from(issue)
    .where(and(eq(issue.projectId, projectId), gte(startedAt, new Date(firstHour(now)))))
    .orderBy(desc(startedAt))
  // The worker tells nobody of an error that did no harm
  return found.filter((row) => !isHarmless(row.impact) && isAbout(condition, row)).map(toToldIssue)
}

/** In each of the last 24 hours */
const countPerHour = (issues: ToldIssue[], now: number) =>
  Array.from({ length: 24 }, (_, hour) => firstHour(now) + hour * HOUR).map((ts) => ({
    ts,
    value: issues.filter(({ at }) => at >= ts && at < ts + HOUR).length,
  }))

/** The issues that the rule really told about, newest first */
async function toldIssues(postgres: Database, ruleId: string, projectId: string, now: number) {
  const { id, kind, fingerprint, title } = issue
  const told = await postgres
    .selectDistinct({ id, kind, fingerprint, title, at: startedAt })
    .from(alertIssue)
    .innerJoin(issue, eq(issue.id, alertIssue.issueId))
    .where(
      and(
        eq(alertIssue.ruleId, ruleId),
        isNotNull(alertIssue.noticeId),
        eq(issue.projectId, projectId),
        gte(startedAt, new Date(firstHour(now))),
      ),
    )
    .orderBy(desc(startedAt))
    .limit(LISTED)
  return told.map(toToldIssue)
}

const NOTHING = { current: null, incidents: [], issues: [] }

/** What a rule would have done over the last 24 hours, with the same functions as the worker */
export async function previewAlert(
  stores: AlertStores,
  project: CountedProject,
  condition: AlertCondition,
  now = Date.now(),
): Promise<AlertPreview> {
  if (condition.metric === 'newIssue') {
    const issues = await newIssues(stores.postgres, project.id, condition, now)
    return { ...NOTHING, condition, series: countPerHour(issues, now), issues: issues.slice(0, LISTED) }
  }
  const [chart, incidents] = await Promise.all([
    chartOfLevel(stores, project, condition, now),
    incidentsIn(stores, project, condition, now),
  ])
  return { condition, ...chart, incidents, issues: [] }
}

type SavedRule = Pick<typeof schema.alertRule.$inferSelect, 'id' | 'condition'>

/** The last 24 hours of a saved rule: everything it watched, and what it really told the team */
export async function pastOfRule(
  stores: AlertStores,
  project: CountedProject,
  { id, condition }: SavedRule,
  incidents: AlertRule['incidents'],
  now: number,
): Promise<Pick<AlertRule, keyof AlertPast>> {
  if (condition.metric !== 'newIssue')
    return { ...(await chartOfLevel(stores, project, condition, now)), incidents, issues: [] }
  const [found, issues] = await Promise.all([
    newIssues(stores.postgres, project.id, condition, now),
    toldIssues(stores.postgres, id, project.id, now),
  ])
  return { ...NOTHING, series: countPerHour(found, now), issues }
}

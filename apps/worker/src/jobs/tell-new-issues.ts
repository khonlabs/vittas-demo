import { toAlertDeploy } from '@vittas/alerts'
import type { AlertIssue, IssueCondition, IssuesNotice } from '@vittas/contracts'
import { failsRequests, HARMLESS } from '@vittas/core'
import { type Database, listDeployments, schema } from '@vittas/postgres'
import { and, asc, eq, gt, inArray, isNull, notExists, notInArray, or, sql } from 'drizzle-orm'
import { saveNotice, stillWatches } from '../alert-notices'
import { each } from '../each'
import { timesInLastDay } from '../errors/stored-errors'
import type { Job, JobContext } from '../job'
import { routeLabelsOf } from '../route-labels'

const { alertIssue, alertNotice, alertRule, issue, project } = schema

/** The first new issue is told at once. What breaks with it follows within minutes, and is told together. */
const wasToldLately = gt(alertNotice.createdAt, sql`now() - interval '5 minutes'`)
/** More than this wait for the next message */
const TOLD_AT_ONCE = 1000
/** Many receivers refuse a body above 100 kB. The message still says how many there are. */
const ISSUES_KEPT = 50
const AT_ONCE = 4

/** One that is over before its message went out needs nobody any more, unless it comes back. Nor does one that turned out to be handled. */
const isWaiting = and(
  isNull(alertIssue.noticeId),
  eq(issue.status, 'open'),
  or(isNull(issue.impact), notInArray(issue.impact, HARMLESS)),
)

type Stores = Pick<JobContext, 'postgres' | 'clickhouse'>

/** The rules with new issues in a project, except the ones that told something about it a moment ago */
const dueMessages = (postgres: Database) =>
  postgres
    .select({ rule: alertRule, project: { id: project.id, slug: project.slug, name: project.name } })
    .from(alertIssue)
    .innerJoin(alertRule, eq(alertRule.id, alertIssue.ruleId))
    .innerJoin(issue, eq(issue.id, alertIssue.issueId))
    .innerJoin(project, eq(project.id, issue.projectId))
    .where(
      and(
        isWaiting,
        notExists(
          postgres
            .select({ id: alertNotice.id })
            .from(alertNotice)
            .where(
              and(eq(alertNotice.ruleId, alertRule.id), eq(alertNotice.projectId, project.id), wasToldLately),
            ),
        ),
      ),
    )
    .groupBy(alertRule.id, project.id)

type Due = Awaited<ReturnType<typeof dueMessages>>[number]

/** What makes requests fail comes first, then what was found first, because the rest is often its effect */
async function waitingIssues(postgres: Database, { rule, project }: Due) {
  const waiting = await postgres
    .select({ id: alertIssue.id, issue })
    .from(alertIssue)
    .innerJoin(issue, eq(issue.id, alertIssue.issueId))
    .where(and(eq(alertIssue.ruleId, rule.id), isWaiting, eq(issue.projectId, project.id)))
    .orderBy(asc(alertIssue.id))
    .limit(TOLD_AT_ONCE)
  return waiting.toSorted((a, b) => Number(failsRequests(b.issue)) - Number(failsRequests(a.issue)))
}

type FoundIssue = typeof issue.$inferSelect

async function aboutIssues(stores: Stores, projectId: string, issues: FoundIssue[]): Promise<AlertIssue[]> {
  const { postgres, clickhouse } = stores
  const [deploys, labels, times] = await Promise.all([
    listDeployments(postgres, projectId, {
      ids: issues.flatMap(({ suspectDeploymentId }) => suspectDeploymentId ?? []),
    }),
    routeLabelsOf(
      clickhouse,
      projectId,
      issues.flatMap(({ routeId }) => routeId ?? []),
    ),
    timesInLastDay(
      stores,
      projectId,
      issues.filter(({ kind }) => kind === 'error'),
    ),
  ])
  return issues.map((found) => {
    const { id, kind, fingerprint, title, service, environment, routeId, impact, evidence } = found
    const suspect = deploys.find((deploy) => deploy.id === found.suspectDeploymentId)
    return {
      id,
      kind,
      fingerprint,
      title,
      service,
      environment,
      route: labels.get(routeId ?? '') ?? null,
      impact,
      evidence: evidence.filter(({ type }) => type !== 'deployment'),
      times: kind === 'error' ? (times.get(id) ?? null) : null,
      firstSeen: found.firstSeenAt.getTime(),
      reopenedAt: found.reopenedAt?.getTime() ?? null,
      worsenedAt: found.worsenedAt?.getTime() ?? null,
      suspectDeploy: suspect ? toAlertDeploy(suspect) : null,
    }
  })
}

async function noticeOf(
  stores: Stores,
  { rule, project }: Due,
  condition: IssueCondition,
  issues: FoundIssue[],
): Promise<IssuesNotice> {
  const { routeId } = condition
  const [about, labels] = await Promise.all([
    aboutIssues(stores, project.id, issues.slice(0, ISSUES_KEPT)),
    routeLabelsOf(stores.clickhouse, project.id, routeId ? [routeId] : []),
  ])
  return {
    event: 'newIssues',
    test: false,
    project: { slug: project.slug, name: project.name },
    rule: { name: rule.name, route: routeId && (labels.get(routeId) ?? routeId), condition },
    total: issues.length,
    issues: about,
  }
}

async function tell(stores: Stores, due: Due) {
  const { rule, project } = due
  if (rule.condition.metric !== 'newIssue') return
  const waiting = await waitingIssues(stores.postgres, due)
  const notice = await noticeOf(
    stores,
    due,
    rule.condition,
    waiting.map((row) => row.issue),
  )
  const areThese = inArray(
    alertIssue.id,
    waiting.map(({ id }) => id),
  )
  await stores.postgres.transaction(async (tx) => {
    if (!(await stillWatches(tx, rule, project.id))) return
    // Another worker may have told about them meanwhile
    if ((await tx.$count(alertIssue, and(areThese, isNull(alertIssue.noticeId)))) < waiting.length) return
    const noticeId = await saveNotice(tx, { ruleId: rule.id, projectId: project.id, notice })
    await tx.update(alertIssue).set({ noticeId }).where(areThese)
  })
}

/** Sends one message about every issue that is new since the last message of the rule in that project */
export const tellNewIssues: Job = {
  name: 'tell-new-issues',
  everyMs: 5_000,
  async run(context) {
    await each(context, await dueMessages(context.postgres), {
      work: (due) => tell(context, due),
      atOnce: AT_ONCE,
      failure: 'Could not tell about new issues',
      about: ({ rule, project }) => ({ ruleId: rule.id, projectId: project.id }),
    })
  },
}

import { count, instant, longList, rawAs, selectErrorGroups } from '@vittas/clickhouse'
import type { Deploy, Evidence, StackFrame } from '@vittas/contracts'
import { batchesOf, errorTitle, framesInApp, MIN_FAILURES } from '@vittas/core'
import { listDeployments, schema } from '@vittas/postgres'
import { and, eq, min } from 'drizzle-orm'
import { each } from '../each'
import { type FoundIssue, isSettled, saveIssues } from '../issues'
import type { Job, JobContext } from '../job'
import { projectsToWatch } from '../projects'
import { cameLater, candidateOf, requestsOn, type Shares } from '../suspect-deploy'
import { detectDeploysOf } from './detect-deployments'

const { deployment, issue } = schema

const DAY = 24 * 60 * 60_000

type ErrorGroup = Awaited<ReturnType<ReturnType<typeof selectErrorGroups>['execute']>>[number]
type SavedIssue = Awaited<ReturnType<typeof savedIssues>>[number]
/** A group with something that its issue doesn't show yet */
type News = { group: ErrorGroup; saved: SavedIssue | undefined }

const keyOf = (...parts: string[]) => parts.join('\n')

const savedIssues = (postgres: JobContext['postgres'], projectId?: string) =>
  postgres
    .select({
      projectId: issue.projectId,
      fingerprint: issue.fingerprint,
      firstSeenAt: issue.firstSeenAt,
      lastSeenAt: issue.lastSeenAt,
      resolvedAt: issue.resolvedAt,
      reopenedAt: issue.reopenedAt,
      suspectDeploymentId: issue.suspectDeploymentId,
      isSettled,
    })
    .from(issue)
    .where(and(eq(issue.kind, 'error'), projectId ? eq(issue.projectId, projectId) : undefined))

/** Leave out the project for the news of all of them */
async function findNews({ postgres, clickhouse }: JobContext, projectId?: string): Promise<News[]> {
  const everyGroup = selectErrorGroups(clickhouse.query)
  const [groups, saved] = await Promise.all([
    (projectId ? everyGroup.where('project_id', 'eq', projectId) : everyGroup).execute(),
    savedIssues(postgres, projectId),
  ])
  const savedOf = new Map(saved.map((row) => [keyOf(row.projectId, row.fingerprint), row]))
  return groups
    .map((group) => ({ group, saved: savedOf.get(keyOf(group.project_id, group.fingerprint)) }))
    .filter(
      ({ group, saved }) =>
        !saved ||
        group.last_seen > saved.lastSeenAt.getTime() ||
        group.first_seen < saved.firstSeenAt.getTime(),
    )
}

/** When the issue was resolved, if the error happened again after that */
const resolvedBefore = ({ group, saved }: News) => {
  const resolvedAt = saved?.resolvedAt?.getTime()
  return resolvedAt !== undefined && group.last_seen > resolvedAt ? resolvedAt : null
}

/** How often each error happened in the last 24 hours, and the stack trace of its latest occurrence */
async function occurrencesOf({ query }: JobContext['clickhouse'], projectId: string, groups: ErrorGroup[]) {
  const totals = new Map<string, number>()
  const stacks = new Map<string, StackFrame[]>()
  for (const batch of batchesOf(groups)) {
    const occurrences = query
      .table('exceptions')
      .where('project_id', 'eq', projectId)
      .where(
        longList(
          'fingerprint',
          'in',
          batch.map((group) => group.fingerprint),
        ),
      )
      .groupBy('fingerprint')
    const [counted, latest] = await Promise.all([
      occurrences
        .where('time', 'gte', instant(Date.now() - DAY))
        .select(['fingerprint', count('total')])
        .execute(),
      occurrences
        .where(
          longList(
            'trace_id',
            'in',
            batch.map((group) => group.latest_occurrence.trace_id),
          ),
        )
        .select(['fingerprint', rawAs<StackFrame[], 'latest'>('argMax(stack, time)', 'latest')])
        .execute(),
    ])
    for (const row of counted) totals.set(row.fingerprint, row.total)
    for (const row of latest) stacks.set(row.fingerprint, row.latest)
  }
  return { totals, stacks }
}

/** How often this error happened on the new version. `at` is when it started or came back. */
async function sharesOf(
  clickhouse: JobContext['clickhouse'],
  { project_id, fingerprint }: ErrorGroup,
  at: number,
  deploy: Deploy,
): Promise<Shares> {
  const failed = clickhouse.query
    .table('exceptions')
    .select(['trace_id', 'route_id'])
    .where('project_id', 'eq', project_id)
    .where('fingerprint', 'eq', fingerprint)
    .where('time', 'gte', instant(at))
  const hasError = 'trace_id IN (SELECT trace_id FROM failed)'
  // An error is recorded when its request ends, which can be long after the request started
  const isSince = `(${hasError} OR toUnixTimestamp64Milli(start_time) >= ${at})`
  const [requests] = await requestsOn(clickhouse, project_id, deploy)
    .withCTE('failed', failed)
    // Other routes never get this far in the code, so they do not show that it was fine
    .where((is) => is.raw('route_id IN (SELECT route_id FROM failed)'))
    .select([count('at_first', `NOT ${isSince}`), count('since', isSince), count('failures', hasError)])
    .execute()
  const { at_first, since, failures } = requests!
  return { atFirst: { count: at_first, failures: 0 }, since: { count: since, failures } }
}

/** Finds the suspect deploy of each group in a project, reading its deploy history once */
async function suspectFinder({ postgres, clickhouse }: JobContext, projectId: string) {
  const [versions, deploys] = await Promise.all([
    postgres
      .select({
        service: deployment.service,
        environment: deployment.environment,
        since: min(deployment.deployedAt),
      })
      .from(deployment)
      .where(eq(deployment.projectId, projectId))
      .groupBy(deployment.service, deployment.environment),
    listDeployments(postgres, projectId, {}),
  ])
  const watchedSince = new Map(
    versions.map((row) => [keyOf(row.service, row.environment), row.since?.getTime()]),
  )

  /** The deploy that this error may come from, and when it started or came back */
  function appearanceOf(news: News) {
    const { group, saved } = news
    const resolvedAt = resolvedBefore(news)
    // The deploy that brought it back was named at that moment. Later requests can only show that it was fine at first.
    if (resolvedAt === null && saved?.reopenedAt)
      return {
        at: saved.reopenedAt.getTime(),
        candidate: deploys.find(({ id }) => id === saved.suspectDeploymentId),
      }
    const { service, environment } = group.latest_occurrence
    const { service_version: version } =
      resolvedAt === null ? group.first_occurrence : group.latest_occurrence
    const at = resolvedAt === null ? group.first_seen : group.last_seen
    const absentSince = resolvedAt ?? watchedSince.get(keyOf(service, environment)) ?? at
    const ofService = deploys.filter(
      (deploy) => deploy.service === service && deploy.environment === environment,
    )
    return { at, candidate: candidateOf({ at, version, absentSince }, ofService) }
  }

  return async (news: News, total: number): Promise<Deploy | null> => {
    const { at, candidate } = appearanceOf(news)
    if (!candidate) return null
    // An error that is still rare can't show that the deploy was fine at first, so there is no need to count requests
    if (total < MIN_FAILURES) return candidate
    return cameLater(await sharesOf(clickhouse, news.group, at, candidate)) ? null : candidate
  }
}

type Details = { total: number; stack: StackFrame[]; suspect: Deploy | null }

function issueOf(group: ErrorGroup, { total, stack, suspect }: Details): FoundIssue {
  const { type, message, service, environment, route_id, trace_id, span_name } = group.latest_occurrence
  const evidence: Evidence[] = [
    {
      id: 'E1',
      type: 'exception',
      traceId: trace_id,
      fingerprint: group.fingerprint,
      exceptionType: type,
      message,
      thrownIn: span_name,
      count: total,
      stack: framesInApp(stack),
    },
  ]
  if (suspect) evidence.push({ id: 'E2', type: 'deployment', deploy: suspect })
  return {
    projectId: group.project_id,
    kind: 'error',
    fingerprint: group.fingerprint,
    title: errorTitle({ type, message }),
    service,
    environment,
    routeId: route_id || null,
    evidence,
    suspectDeploymentId: suspect?.id ?? null,
    firstSeenAt: new Date(group.first_seen),
    lastSeenAt: new Date(group.last_seen),
  }
}

async function saveNews(context: JobContext, projectId: string, news: News[]) {
  // An error in the first request of a new version arrives together with that version. The deploy has to be known first to link them.
  await detectDeploysOf(context, projectId)
  // The rest have evidence that `saveIssues` no longer changes, so only the times of these groups are new
  const following = news.filter((item) => !item.saved?.isSettled || resolvedBefore(item) !== null)
  const [{ totals, stacks }, suspectOf] = await Promise.all([
    occurrencesOf(
      context.clickhouse,
      projectId,
      following.map(({ group }) => group),
    ),
    suspectFinder(context, projectId),
  ])
  const totalOf = ({ fingerprint }: ErrorGroup) => totals.get(fingerprint) ?? 0
  const suspects = new Map(
    await Promise.all(
      following.map(async (item) => [item.group, await suspectOf(item, totalOf(item.group))] as const),
    ),
  )
  await saveIssues(
    context.postgres,
    news.map(({ group }) =>
      issueOf(group, {
        total: totalOf(group),
        stack: stacks.get(group.fingerprint) ?? [],
        suspect: suspects.get(group) ?? null,
      }),
    ),
  )
}

/** Each group of errors in one project becomes an issue */
export async function groupErrorsOf(context: JobContext, projectId: string) {
  const news = await findNews(context, projectId)
  if (news.length > 0) await saveNews(context, projectId, news)
}

/** Each group of errors becomes one issue whose status the team can manage */
export const groupErrors: Job = {
  name: 'group-errors',
  everyMs: 10_000,
  async run(context) {
    const news = Map.groupBy(await findNews(context), ({ group }) => group.project_id)
    if (news.size === 0) return
    const projects = await projectsToWatch(context.postgres)
    await each(
      context,
      projects.filter(({ id }) => news.has(id)),
      {
        work: ({ id }) => saveNews(context, id, news.get(id)!),
        atOnce: 4,
        failure: 'Error grouping failed',
        about: ({ id }) => ({ projectId: id }),
      },
    )
  },
}

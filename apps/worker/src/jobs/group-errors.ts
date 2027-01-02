import type { Deploy, ErrorImpact, Evidence, StackFrame } from '@vittas/contracts'
import { errorTitle, framesInApp } from '@vittas/core'
import { each } from '../each'
import { settleEarlyErrors, tracesToSettle } from '../errors/early-errors'
import { beginsToHarm, errorsIn, findNews, type FoundError, resolvedBefore } from '../errors/found-errors'
import { impactOf } from '../errors/impacts'
import { latestStacks, saveFingerprints } from '../errors/stored-errors'
import { suspectFinder } from '../errors/suspects'
import { type FoundIssue, saveIssues } from '../issues'
import type { Job, JobContext } from '../job'
import { projectsToWatch } from '../projects'
import { detectDeploysOf } from './detect-deployments'

type Details = { impact: ErrorImpact; stack: StackFrame[]; suspect: Deploy | null }

function issueOf(
  { fingerprint, first, latest, groups }: FoundError,
  { impact, stack, suspect }: Details,
): FoundIssue {
  const { type, message, service, environment, trace_id, span_name } = latest.latest_occurrence
  const inRequest = groups.find(({ latest_occurrence }) => latest_occurrence.route_id !== '')
  const evidence: Evidence[] = [
    {
      id: 'E1',
      type: 'exception',
      traceId: trace_id,
      fingerprint,
      exceptionType: type,
      message,
      thrownIn: span_name,
      // It keeps happening, so a count saved here would be wrong a minute later
      count: null,
      stack: framesInApp(stack),
    },
  ]
  if (suspect) evidence.push({ id: 'E2', type: 'deployment', deploy: suspect })
  return {
    projectId: latest.project_id,
    kind: 'error',
    fingerprint,
    title: errorTitle({ type, message }),
    service,
    environment,
    routeId: inRequest?.latest_occurrence.route_id ?? null,
    impact,
    evidence,
    suspectDeploymentId: suspect?.id ?? null,
    firstSeenAt: new Date(first.first_seen),
    lastSeenAt: new Date(latest.last_seen),
  }
}

/** Works something out for each error, all at the same time */
const ofEach = async <T>(errors: FoundError[], work: (error: FoundError) => Promise<T>) =>
  new Map(await Promise.all(errors.map(async (error) => [error, await work(error)] as const)))

async function saveErrors(context: JobContext, projectId: string, news: FoundError[]) {
  const impacts = await ofEach(news, (error) => impactOf(context, projectId, error))
  // The rest have evidence that `saveIssues` no longer changes, so only their times and what they did are new
  const following = news.filter(
    (error) =>
      !error.issue?.isSettled || resolvedBefore(error) !== null || beginsToHarm(error, impacts.get(error)!),
  )
  const [stacks, suspectOf] = await Promise.all([
    latestStacks(
      context.clickhouse,
      projectId,
      following.map(({ latest }) => latest),
    ),
    suspectFinder(context, projectId),
  ])
  const stackOf = ({ latest }: FoundError) => stacks.get(latest.fingerprint) ?? []
  const suspects = await ofEach(following, (error) =>
    suspectOf({ error, impact: impacts.get(error)!, stack: stackOf(error) }),
  )
  const issues = news.map((error) =>
    issueOf(error, {
      impact: impacts.get(error)!,
      stack: stackOf(error),
      suspect: suspects.get(error) ?? null,
    }),
  )
  await context.postgres.transaction((tx) => saveIssues(tx, issues))
}

type Stored = Parameters<typeof errorsIn>[2]

async function saveNews(context: JobContext, projectId: string, stored: Stored) {
  // An error in the first request of a new version arrives together with that version. The deploy has to be known first to link them.
  await detectDeploysOf(context, projectId)
  const { errors, news, readings } = await errorsIn(context, projectId, stored)
  await saveErrors(context, projectId, news)
  const issueOf = new Map(
    errors.flatMap(({ fingerprint: ofIssue, groups }) =>
      groups.map(({ fingerprint }) => [fingerprint, ofIssue]),
    ),
  )
  await saveFingerprints(context.postgres, projectId, readings, issueOf)
}

/** Says what came of the errors in work that has ended meanwhile, before anyone looks at them */
async function settleEnded(context: JobContext, projectId?: string) {
  const ended = Map.groupBy(await tracesToSettle(context, projectId), ({ project_id }) => project_id)
  await each(context, [...ended], {
    work: ([id, traces]) =>
      settleEarlyErrors(
        context,
        id,
        traces.map(({ trace_id }) => trace_id),
      ),
    // Errors are told without it too, and the next run tries again
    outOf: Number.POSITIVE_INFINITY,
    failure: 'Could not find out what errors in long requests did',
    about: ([projectId]) => ({ projectId }),
  })
}

/** Each error in one project becomes an issue */
export async function groupErrorsOf(context: JobContext, projectId: string) {
  await settleEnded(context, projectId)
  const stored = (await findNews(context, projectId)).get(projectId)
  if (stored) await saveNews(context, projectId, stored)
}

/** Each error becomes one issue whose status the team can manage */
export const groupErrors: Job = {
  name: 'group-errors',
  everyMs: 10_000,
  async run(context) {
    await settleEnded(context)
    const news = await findNews(context)
    if (news.size === 0) return
    const projects = await projectsToWatch(context.postgres)
    await each(
      context,
      projects.filter(({ id }) => news.has(id)),
      {
        work: ({ id }) => saveNews(context, id, news.get(id)!),
        atOnce: 4,
        outOf: projects.length,
        failure: 'Error grouping failed',
        about: ({ id }) => ({ projectId: id }),
      },
    )
  },
}

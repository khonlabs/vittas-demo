import type { ClickHouse, CountedProject } from '@vittas/clickhouse'
import { DEFAULT_SAMPLING_POLICY } from '@vittas/contracts'
import { HABITS_MS } from '@vittas/core'
import { type Database, listDeployments, schema } from '@vittas/postgres'
import { and, eq, gte, ne } from 'drizzle-orm'
import type { DetectContext, Detected, Detector, Window } from '../detect/finding'
import { detectRegressions } from '../detect/regressions'
import { detectRepeatedQueries } from '../detect/repeated-queries'
import { detectSlowDependencies } from '../detect/slow-dependencies'
import { each } from '../each'
import { resolveRecovered, saveIssues } from '../issues'
import type { Job } from '../job'
import { projectsToWatch } from '../projects'

const { issue } = schema

const DAY = 24 * 60 * 60_000
/** Keeps checking whether a worse route has recovered for this long. After that, the values before the deploy are too old to compare. */
const FOLLOW_MS = 7 * DAY

const DETECTORS: Detector[] = [detectRegressions, detectRepeatedQueries, detectSlowDependencies]

async function detectAll(context: DetectContext, window: Window): Promise<Detected> {
  const results = await Promise.all(DETECTORS.map((detect) => detect(context, window)))
  return {
    findings: results.flatMap(({ findings }) => findings),
    over: results.flatMap(({ over }) => over),
  }
}

/** Issues that detectors saved before and that still matter */
const knownIssues = (postgres: Database, projectId: string, since: number) =>
  postgres
    .select({
      kind: issue.kind,
      fingerprint: issue.fingerprint,
      status: issue.status,
      resolvedAt: issue.resolvedAt,
      suspectDeploymentId: issue.suspectDeploymentId,
    })
    .from(issue)
    .where(
      and(
        eq(issue.projectId, projectId),
        // Errors are grouped by their own job
        ne(issue.kind, 'error'),
        gte(issue.lastSeenAt, new Date(since)),
      ),
    )

type Stores = { postgres: Database; clickhouse: ClickHouse }

/** Every issue of a project that the data up to `now` shows, and which ones are over by then */
export async function findIssues(
  { postgres, clickhouse }: Stores,
  project: CountedProject,
  now: number,
): Promise<Detected> {
  const [deploys, policy, known] = await Promise.all([
    listDeployments(postgres, project.id, { from: now - FOLLOW_MS - HABITS_MS, to: now }),
    postgres.query.samplingPolicy.findFirst({ where: { projectId: project.id } }),
    knownIssues(postgres, project.id, now - FOLLOW_MS),
  ])
  const context: DetectContext = {
    postgres,
    clickhouse,
    project,
    deploys,
    regressed: new Set(known.flatMap(({ suspectDeploymentId: id }) => id ?? [])),
    open: new Set(known.flatMap(({ status, fingerprint }) => (status === 'open' ? fingerprint : []))),
    slowMs: policy?.slowMs ?? DEFAULT_SAMPLING_POLICY.slowMs,
  }
  const detect = (from: number) => detectAll(context, { from, to: now })
  const { findings, over } = await detect(now - DAY)

  const resolvedAt = new Map(
    known.flatMap(({ fingerprint, resolvedAt }) =>
      resolvedAt && resolvedAt.getTime() > now - DAY ? [[fingerprint, resolvedAt.getTime()] as const] : [],
    ),
  )
  const unresolved = findings.filter(({ fingerprint }) => !resolvedAt.has(fingerprint))
  // Data from before it was marked as resolved is still in the checked period, so check only what came later to see if it is really back
  const moments = findings.flatMap(({ fingerprint, lastSeen }) => {
    const at = resolvedAt.get(fingerprint)
    return at !== undefined && lastSeen > at ? at : []
  })
  const recurred = await Promise.all(
    [...new Set(moments)].map(async (from) =>
      (await detect(from)).findings.filter(({ fingerprint }) => resolvedAt.get(fingerprint) === from),
    ),
  )
  return { findings: [...unresolved, ...recurred.flat()], over }
}

/** Saves every issue of one project, with evidence, and resolves the ones that are over */
export async function detectIssuesOf(
  { postgres, clickhouse }: Stores,
  project: CountedProject,
  now = Date.now(),
) {
  const { findings, over } = await findIssues({ postgres, clickhouse }, project, now)
  const issues = findings.map(({ suspect, firstSeen, lastSeen, ...finding }) => ({
    ...finding,
    projectId: project.id,
    suspectDeploymentId: suspect?.id ?? null,
    firstSeenAt: new Date(firstSeen),
    lastSeenAt: new Date(lastSeen),
  }))
  // Together, because nobody has to hear of an issue that is over by the time it is found
  await postgres.transaction(async (tx) => {
    await saveIssues(tx, issues)
    await resolveRecovered(tx, project.id, over, now)
  })
}

/** Compares before and after deploys, finds repeated queries and slow external services, and saves them as issues */
export const detectIssues: Job = {
  name: 'detect-issues',
  everyMs: 60_000,
  run: async (context) =>
    each(context, await projectsToWatch(context.postgres), {
      work: (project) => detectIssuesOf(context, project),
      failure: 'Issue detection failed',
      about: ({ id }) => ({ projectId: id }),
    }),
}

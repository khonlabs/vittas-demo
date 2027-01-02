import type { Issue, IssueDetail, IssuesPage, IssuesQuery, IssueStatus, IssueView } from '@vittas/contracts'
import { type Beginning, failsRequests, isHarmless, startedAt } from '@vittas/core'
import { type Database, listDeployments, schema } from '@vittas/postgres'
import { and, count, desc, eq, inArray, isNotNull, isNull, type SQL, sql } from 'drizzle-orm'

const { alertIssue, errorFingerprint, issue } = schema

const PAGE_SIZE = 100

async function toIssues(
  postgres: Database,
  projectId: string,
  rows: (typeof issue.$inferSelect)[],
): Promise<Issue[]> {
  const deploys = await listDeployments(postgres, projectId, {
    ids: [...new Set(rows.flatMap((row) => row.suspectDeploymentId ?? []))],
  })
  const deployOf = new Map(deploys.map((deploy) => [deploy.id, deploy]))
  return rows.map(({ suspectDeploymentId, firstSeenAt, lastSeenAt, ...row }) => ({
    id: row.id,
    kind: row.kind,
    fingerprint: row.fingerprint,
    title: row.title,
    status: row.status,
    service: row.service,
    environment: row.environment,
    routeId: row.routeId,
    impact: row.impact,
    evidence: row.evidence,
    suspectDeploy: deployOf.get(suspectDeploymentId ?? '') ?? null,
    firstSeen: firstSeenAt.getTime(),
    lastSeen: lastSeenAt.getTime(),
    reopenedAt: row.reopenedAt?.getTime() ?? null,
    worsenedAt: row.worsenedAt?.getTime() ?? null,
    recoveredAt: row.recovered ? row.resolvedAt!.getTime() : null,
  }))
}

/** The last deploy of this service to this environment before something started there */
export async function deployBefore(
  postgres: Database,
  projectId: string,
  issue: Pick<Issue, 'service' | 'environment'> & Beginning,
) {
  const { service, environment } = issue
  const [deploy] = await listDeployments(postgres, projectId, {
    services: [service],
    environment,
    to: startedAt(issue),
    limit: 1,
  })
  return deploy ?? null
}

/** One issue. Null when the project has none with this ID. */
export async function issueDetailOf(
  postgres: Database,
  projectId: string,
  id: string,
): Promise<IssueDetail | null> {
  const rows = await postgres.query.issue.findMany({ where: { projectId, id } })
  const [issue] = await toIssues(postgres, projectId, rows)
  return issue ? { ...issue, deployBefore: await deployBefore(postgres, projectId, issue) } : null
}

/** Which list an issue is on */
const viewOf = sql<IssueView>`case when ${issue.status} = 'open' and ${issue.impact} = 'background' then 'background' else ${issue.status}::text end`

/** The message of an error is in its evidence */
const searched = sql`lower(concat_ws(' ', ${issue.title}, ${issue.service}, ${issue.evidence}::text))`
const includes = (text: string) => sql`strpos(${searched}, lower(${text})) > 0`

type Selection = Partial<IssuesQuery> & { pageSize?: number }

/** One page of a list of issues, with how many there are on every list */
export async function listIssues(
  postgres: Database,
  projectId: string,
  { environment, service, view = 'open', kind, q, page = 1, pageSize = PAGE_SIZE }: Selection,
): Promise<IssuesPage> {
  const inScope = and(
    eq(issue.projectId, projectId),
    environment ? eq(issue.environment, environment) : undefined,
    service ? eq(issue.service, service) : undefined,
  )
  const matches = and(kind && eq(issue.kind, kind), q ? includes(q) : undefined)
  const groups = {
    view: viewOf,
    service: issue.service,
    kind: issue.kind,
    impact: issue.impact,
    isFromDeploy: sql<boolean>`${isNotNull(issue.suspectDeploymentId)}`,
    isMatch: matches ? sql<boolean>`${matches}` : sql<boolean>`true`,
  }
  const counted = await postgres
    .select({ ...groups, total: count() })
    .from(issue)
    .where(inScope)
    .groupBy(sql`1, 2, 3, 4, 5, 6`)
  type Counted = (typeof counted)[number]
  const sumOf = (groups: Counted[], isCounted: (group: Counted) => boolean = () => true) =>
    groups.filter(isCounted).reduce((sum, { total }) => sum + total, 0)
  const inView = (view: IssueView) => sumOf(counted, (group) => group.view === view && group.isMatch)
  const counts = {
    open: inView('open'),
    background: inView('background'),
    resolved: inView('resolved'),
    ignored: inView('ignored'),
  }
  // The last page is gone when someone resolves everything on it
  const shown = Math.min(page, Math.max(1, Math.ceil(counts[view] / pageSize)))
  const rows = await postgres
    .select()
    .from(issue)
    .where(and(inScope, matches, eq(viewOf, view)))
    .orderBy(
      ...(view === 'open' ? [sql`coalesce(${issue.impact} = 'handled', false)`] : []),
      desc(issue.lastSeenAt),
      issue.id,
    )
    .limit(pageSize)
    .offset((shown - 1) * pageSize)
  const open = Map.groupBy(
    counted.filter((group) => group.view === 'open'),
    (group) => group.service,
  )
  return {
    view,
    page: shown,
    pageSize,
    items: await toIssues(postgres, projectId, rows),
    counts,
    open: [...open].map(([service, groups]) => ({
      service,
      count: sumOf(groups),
      broken: sumOf(groups, failsRequests),
      handled: sumOf(groups, ({ impact }) => isHarmless(impact)),
      fromDeploy: sumOf(groups, ({ isFromDeploy }) => isFromDeploy),
    })),
  }
}

/** The issue that an error belongs to, whichever of its fingerprints is known */
export const issueOfError = (postgres: Database, projectId: string, fingerprint: string) =>
  postgres
    .select({ id: errorFingerprint.issueId })
    .from(errorFingerprint)
    .where(and(eq(errorFingerprint.projectId, projectId), eq(errorFingerprint.fingerprint, fingerprint)))

/** The issues that these errors belong to, by fingerprint. One that only just arrived has none yet. */
export async function issuesOfErrors(
  postgres: Database,
  projectId: string,
  fingerprints: string[],
): Promise<Map<string, string>> {
  if (fingerprints.length === 0) return new Map()
  const found = await postgres
    .select({ fingerprint: errorFingerprint.fingerprint, issueId: errorFingerprint.issueId })
    .from(errorFingerprint)
    .where(
      and(eq(errorFingerprint.projectId, projectId), inArray(errorFingerprint.fingerprint, fingerprints)),
    )
  return new Map(found.map(({ fingerprint, issueId }) => [fingerprint, issueId]))
}

type Change = { status: IssueStatus; userId: string }

/**
 * Changes the status of matching issues. Returns `false` when the project has no such issue.
 * Whoever does that knows the issue, so alert rules that were still to tell about it don't, also when it is opened again.
 */
export const setIssueStatus = (
  postgres: Database,
  projectId: string,
  which: SQL,
  { status, userId }: Change,
) =>
  postgres.transaction(async (tx) => {
    const resolved = status === 'resolved'
    const changed = await tx
      .update(issue)
      .set({
        status,
        resolvedAt: resolved ? new Date() : null,
        resolvedBy: resolved ? userId : null,
        recovered: false,
      })
      .where(and(eq(issue.projectId, projectId), which))
      .returning({ id: issue.id })
    const ids = changed.map(({ id }) => id)
    await tx.delete(alertIssue).where(and(inArray(alertIssue.issueId, ids), isNull(alertIssue.noticeId)))
    return ids.length > 0
  })

import type { Issue, IssueDetail, IssuesPage, IssuesQuery, IssueStatus, IssueView } from '@vittas/contracts'
import { type Beginning, failsRequests, isHarmless, startedAt } from '@vittas/core'
import { type Database, listDeployments, schema } from '@vittas/postgres'
import { and, count, eq, getColumns, inArray, isNotNull, isNull, type SQL, sql } from 'drizzle-orm'
import { type Order, pageOfList } from './page'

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

/** How many issues are open in a part of a project. `urgent` are those that the app did not handle by itself, and `broken` make requests fail. */
export async function countOpen(
  postgres: Database,
  projectId: string,
  { environment, service }: Pick<IssuesQuery, 'environment' | 'service'>,
) {
  const groups = await postgres
    .select({ kind: issue.kind, impact: issue.impact, total: count() })
    .from(issue)
    .where(
      and(
        eq(issue.projectId, projectId),
        environment ? eq(issue.environment, environment) : undefined,
        service ? eq(issue.service, service) : undefined,
        eq(viewOf, 'open'),
      ),
    )
    .groupBy(issue.kind, issue.impact)
  const sumOf = (isCounted: (group: (typeof groups)[number]) => boolean) =>
    groups.filter(isCounted).reduce((sum, { total }) => sum + total, 0)
  return {
    count: sumOf(() => true),
    urgent: sumOf(({ impact }) => !isHarmless(impact)),
    broken: sumOf(failsRequests),
  }
}

const LAST_SEEN_MS = `trunc(extract(epoch from last_seen_at) * 1000)`
/** More milliseconds than any date has */
const ABOVE_ALL = 1e15

/** The latest first. Of the open ones, errors that the app handled come after all others, so the rest gets a higher number. */
const orderOf = (view: IssueView): Order => {
  const column =
    view === 'open'
      ? `(${LAST_SEEN_MS} + case when impact = 'handled' then 0 else ${ABOVE_ALL} end)`
      : LAST_SEEN_MS
  return {
    column,
    asNumber: `${column}::float8`,
    fromNumber: String,
    tie: `replace(id::text, '-', '')`,
    direction: 'DESC',
  }
}

type Selection = Partial<IssuesQuery> & { pageSize?: number }

/** One page of a list of issues, with how many there are on every list */
export async function listIssues(
  postgres: Database,
  projectId: string,
  { environment, service, view = 'open', kind, q, page: address, pageSize = PAGE_SIZE }: Selection,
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
  const order = orderOf(view)
  const meeting = (condition?: string) =>
    and(inScope, matches, eq(viewOf, view), condition ? sql.raw(condition) : undefined)
  const page = await pageOfList({
    order,
    address,
    pageSize,
    count: async (condition) => (condition ? postgres.$count(issue, meeting(condition)) : counts[view]),
    read: ({ condition, limit, offset }) =>
      postgres
        .select({
          ...getColumns(issue),
          value: sql<number>`${sql.raw(order.asNumber)}`,
          tie: sql<string>`${sql.raw(order.tie)}`,
        })
        .from(issue)
        .where(meeting(condition))
        .orderBy(sql.raw(`${order.column} desc, ${order.tie} desc`))
        .limit(limit)
        .offset(offset),
  })
  const open = Map.groupBy(
    counted.filter((group) => group.view === 'open'),
    (group) => group.service,
  )
  return {
    ...page,
    items: await toIssues(postgres, projectId, page.items),
    view,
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

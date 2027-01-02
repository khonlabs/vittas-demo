import { batchesOf } from '@vittas/core'
import { type Database, schema } from '@vittas/postgres'
import { and, type Column, eq, inArray, sql } from 'drizzle-orm'

const { issue } = schema

export type FoundIssue = Pick<
  typeof issue.$inferInsert,
  | 'projectId'
  | 'kind'
  | 'fingerprint'
  | 'title'
  | 'service'
  | 'environment'
  | 'routeId'
  | 'evidence'
  | 'suspectDeploymentId'
  | 'firstSeenAt'
  | 'lastSeenAt'
>

const found = (column: Column) => sql`excluded.${sql.identifier(column.name)}`

/** Happened after it was marked as resolved. A late trace of an older event does not reopen it. */
const recurred = sql`(${issue.status} = 'resolved' and ${found(issue.lastSeenAt)} > ${issue.resolvedAt})`

/**
 * At first the evidence still follows the incoming data, then it is frozen until the issue comes back.
 * AI explanations cite this evidence, and users must be able to read it after telemetry expires.
 */
export const isSettled = sql<boolean>`now() >= coalesce(${issue.reopenedAt}, ${issue.createdAt}) + interval '2 hours'`

const untilSettled = (column: Column) =>
  sql`case when ${isSettled} and not ${recurred} then ${column} else ${found(column)} end`
const clearedWhenRecurred = (column: Column) => sql`case when ${recurred} then null else ${column} end`

/**
 * Saves the issues found by detectors. Saving the same data again changes nothing.
 * Issues the user ignored stay ignored. Resolved ones reopen when they happen again.
 */
export async function saveIssues(postgres: Database, issues: FoundIssue[]) {
  for (const batch of batchesOf(issues))
    await postgres
      .insert(issue)
      .values(batch)
      .onConflictDoUpdate({
        target: [issue.projectId, issue.fingerprint],
        // Every expression sees the values from before the update, so the order of the lines does not matter
        set: {
          title: untilSettled(issue.title),
          routeId: untilSettled(issue.routeId),
          evidence: untilSettled(issue.evidence),
          firstSeenAt: sql`least(${issue.firstSeenAt}, ${found(issue.firstSeenAt)})`,
          lastSeenAt: sql`greatest(${issue.lastSeenAt}, ${found(issue.lastSeenAt)})`,
          status: sql`case when ${recurred} then 'open' else ${issue.status} end`,
          reopenedAt: sql`case when ${recurred} then ${found(issue.lastSeenAt)} else ${issue.reopenedAt} end`,
          resolvedAt: clearedWhenRecurred(issue.resolvedAt),
          resolvedBy: clearedWhenRecurred(issue.resolvedBy),
          recovered: sql`${issue.recovered} and not ${recurred}`,
          // Follows the evidence too. More requests can show that the deploy was fine at first,
          // and the deploy that brought it back is not the one that caused it the first time.
          suspectDeploymentId: untilSettled(issue.suspectDeploymentId),
        },
      })
}

/** Resolves issues whose problem has ended, so the open ones are those that still need someone. Ignored ones stay ignored. */
export async function resolveRecovered(
  postgres: Database,
  projectId: string,
  fingerprints: string[],
  at: number,
) {
  if (fingerprints.length === 0) return
  await postgres
    .update(issue)
    .set({ status: 'resolved', resolvedAt: new Date(at), recovered: true })
    .where(
      and(eq(issue.projectId, projectId), eq(issue.status, 'open'), inArray(issue.fingerprint, fingerprints)),
    )
}

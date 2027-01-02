import { batchesOf, HARMLESS } from '@vittas/core'
import { schema, type Transaction } from '@vittas/postgres'
import { and, type Column, eq, inArray, sql } from 'drizzle-orm'
import { queueForAlerts, rulesAboutIssues } from './new-issues'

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
  | 'impact'
  | 'evidence'
  | 'suspectDeploymentId'
  | 'firstSeenAt'
  | 'lastSeenAt'
>

const found = (column: Column) => sql`excluded.${sql.identifier(column.name)}`

/** Happened after it was marked as resolved. A late trace of an older event does not reopen it. */
const recurred = sql`(${issue.status} = 'resolved' and ${found(issue.lastSeenAt)} > ${issue.resolvedAt})`

/**
 * At first the evidence still follows the incoming data, then it is frozen until the issue comes back or gets worse.
 * AI explanations cite this evidence, and users must be able to read it after telemetry expires.
 */
export const isSettled = sql<boolean>`now() >= coalesce(greatest(${issue.reopenedAt}, ${issue.worsenedAt}), ${issue.createdAt}) + interval '2 hours'`

/** The app handled this error until now. What was known then can say nothing about why it does harm. */
const worsened = sql`coalesce(not ${recurred} and ${issue.impact} in ${HARMLESS} and ${found(issue.impact)} not in ${HARMLESS}, false)`

const untilSettled = (column: Column) =>
  sql`case when ${isSettled} and not ${recurred} and not ${worsened} then ${column} else ${found(column)} end`
const clearedWhenRecurred = (column: Column) => sql`case when ${recurred} then null else ${column} end`

/** Nobody has to hear about it. The other kinds of issue have no impact, and always mean that something got worse. */
const isQuiet = (row: 'old' | 'new') =>
  sql`coalesce(${sql.identifier(row)}.${sql.identifier(issue.impact.name)} in ${HARMLESS}, false)`

/**
 * For `returning`: this issue is worth a message now. It is open and did harm, and before this moment nobody had seen it,
 * it was resolved, or it was an error that did no harm yet.
 */
const isWorthAMessage = sql<boolean>`new.status = 'open' and not ${isQuiet('new')} and (old.status is distinct from 'open' or ${isQuiet('old')})`

/**
 * Saves the issues found by detectors, and puts those that are worth a message in the next one of the alert rules about them.
 * Saving the same data again changes nothing. Issues the user ignored stay ignored. Resolved ones reopen when they happen again.
 */
export async function saveIssues(tx: Transaction, issues: FoundIssue[]) {
  const rules = await rulesAboutIssues(
    tx,
    issues.map(({ projectId }) => projectId),
  )
  for (const batch of batchesOf(issues)) {
    const saved = await saveBatch(tx, batch)
    await queueForAlerts(
      tx,
      rules,
      saved.filter((row) => row.isWorthAMessage),
    )
  }
}

const saveBatch = (tx: Transaction, batch: FoundIssue[]) =>
  tx
    .insert(issue)
    .values(batch)
    .onConflictDoUpdate({
      target: [issue.projectId, issue.fingerprint],
      // Every expression sees the values from before the update, so the order of the lines does not matter
      set: {
        title: untilSettled(issue.title),
        routeId: untilSettled(issue.routeId),
        // Never gets better, unless it comes back and does less harm than before
        impact: sql`case when ${recurred} then ${found(issue.impact)} else greatest(${issue.impact}, ${found(issue.impact)}) end`,
        evidence: untilSettled(issue.evidence),
        firstSeenAt: sql`least(${issue.firstSeenAt}, ${found(issue.firstSeenAt)})`,
        lastSeenAt: sql`greatest(${issue.lastSeenAt}, ${found(issue.lastSeenAt)})`,
        status: sql`case when ${recurred} then 'open' else ${issue.status} end`,
        reopenedAt: sql`case when ${recurred} then ${found(issue.lastSeenAt)} else ${issue.reopenedAt} end`,
        worsenedAt: sql`case when ${worsened} then ${found(issue.lastSeenAt)} when ${recurred} then null else ${issue.worsenedAt} end`,
        resolvedAt: clearedWhenRecurred(issue.resolvedAt),
        resolvedBy: clearedWhenRecurred(issue.resolvedBy),
        recovered: sql`${issue.recovered} and not ${recurred}`,
        // Follows the evidence too. More requests can show that the deploy was fine at first,
        // and the deploy that brought it back is not the one that caused it the first time.
        suspectDeploymentId: untilSettled(issue.suspectDeploymentId),
      },
    })
    .returning({
      id: issue.id,
      projectId: issue.projectId,
      kind: issue.kind,
      environment: issue.environment,
      routeId: issue.routeId,
      isWorthAMessage,
    })

/** Resolves issues whose problem has ended, so the open ones are those that still need someone. Ignored ones stay ignored. */
export async function resolveRecovered(
  tx: Transaction,
  projectId: string,
  fingerprints: string[],
  at: number,
) {
  if (fingerprints.length === 0) return
  await tx
    .update(issue)
    .set({ status: 'resolved', resolvedAt: new Date(at), recovered: true })
    .where(
      and(eq(issue.projectId, projectId), eq(issue.status, 'open'), inArray(issue.fingerprint, fingerprints)),
    )
}

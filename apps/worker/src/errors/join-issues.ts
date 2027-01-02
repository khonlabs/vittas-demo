import { isHarmless, worstKnownImpact } from '@vittas/core'
import { type Database, schema, type Transaction } from '@vittas/postgres'
import { and, asc, eq, inArray, ne } from 'drizzle-orm'

const { alertIssue, chatQuestion, errorFingerprint, issue, issueExplanation } = schema

type Issue = typeof issue.$inferSelect

const latest = (times: (Date | null)[]) =>
  times.reduce((latest, time) => (time && (!latest || time > latest) ? time : latest), null)

/**
 * What people decided about one of them counts for the error. But one that someone resolved is open again when the error
 * happened after that, whichever of its messages it had.
 */
function decisionOn(issues: Issue[], lastSeenAt: Date): Partial<Issue> {
  const stillOpen = { resolvedAt: null, resolvedBy: null }
  if (issues.some(({ status }) => status === 'ignored')) return { status: 'ignored', ...stillOpen }
  const resolved = issues.filter(({ status }) => status === 'resolved')
  const resolvedAt = latest(resolved.map((one) => one.resolvedAt))
  if (!resolvedAt) return { status: 'open', ...stillOpen }
  if (lastSeenAt > resolvedAt)
    return { status: 'open', ...stillOpen, reopenedAt: lastSeenAt, worsenedAt: null }
  const { resolvedBy } = resolved.find((one) => one.resolvedAt === resolvedAt)!
  return { status: 'resolved', resolvedAt, resolvedBy }
}

/** One that did harm from the start means that the app never handled all of it */
function worsenedAt(issues: Issue[]) {
  const harmful = issues.filter(({ impact }) => !isHarmless(impact))
  return harmful.every((one) => one.worsenedAt) ? latest(harmful.map((one) => one.worsenedAt)) : null
}

/** An explanation has its own copy of the evidence, so it stays right. Only one of an issue can wait for its answer. */
async function moveExplanations(tx: Transaction, issueIds: string[], to: string) {
  const ofAll = inArray(issueExplanation.issueId, issueIds)
  const [waiting] = await tx
    .select({ id: issueExplanation.id })
    .from(issueExplanation)
    .where(and(ofAll, eq(issueExplanation.status, 'pending')))
    .orderBy(asc(issueExplanation.createdAt))
    .limit(1)
  if (waiting)
    await tx
      .delete(issueExplanation)
      .where(and(ofAll, eq(issueExplanation.status, 'pending'), ne(issueExplanation.id, waiting.id)))
  await tx.update(issueExplanation).set({ issueId: to }).where(ofAll)
}

/**
 * What alert rules told about these issues, and what they still have to tell, now belongs to one of them. A rule that
 * told about the error while it was open doesn't tell about it again, and no message names it twice.
 */
async function moveNews(tx: Transaction, issues: Issue[], to: string) {
  const ofAll = inArray(
    alertIssue.issueId,
    issues.map(({ id }) => id),
  )
  const isOpen = new Set(issues.flatMap(({ id, status }) => (status === 'open' ? id : [])))
  const news = await tx.select().from(alertIssue).where(ofAll).orderBy(asc(alertIssue.id)).for('update')
  const repeated = [...Map.groupBy(news, ({ ruleId }) => ruleId).values()].flatMap((ofRule) => {
    const waiting = ofRule.filter(({ noticeId }) => noticeId === null)
    const isKnown = ofRule.some(({ noticeId, issueId }) => noticeId !== null && isOpen.has(issueId))
    return isKnown ? waiting : waiting.slice(1)
  })
  if (repeated.length > 0)
    await tx.delete(alertIssue).where(
      inArray(
        alertIssue.id,
        repeated.map(({ id }) => id),
      ),
    )
  await tx.update(alertIssue).set({ issueId: to }).where(ofAll)
}

/** Makes one issue of several that are the same error. The oldest one stays, because people know it already. */
export const joinIssues = (postgres: Database, ids: string[]) =>
  postgres.transaction(async (tx) => {
    const issues = await tx
      .select()
      .from(issue)
      .where(inArray(issue.id, ids))
      .orderBy(asc(issue.createdAt), asc(issue.firstSeenAt))
      .for('update')
    const [oldest, ...others] = issues
    if (!oldest || others.length === 0) return
    const lastSeenAt = latest(issues.map((one) => one.lastSeenAt))!
    await tx
      .update(issue)
      .set({
        firstSeenAt: issues.map((one) => one.firstSeenAt).reduce((a, b) => (a < b ? a : b)),
        lastSeenAt,
        reopenedAt: latest(issues.map((one) => one.reopenedAt)),
        impact: worstKnownImpact(issues.flatMap((one) => one.impact ?? [])),
        worsenedAt: worsenedAt(issues),
        ...decisionOn(issues, lastSeenAt),
      })
      .where(eq(issue.id, oldest.id))
    await tx
      .update(errorFingerprint)
      .set({ issueId: oldest.id })
      .where(inArray(errorFingerprint.issueId, ids))
    await moveExplanations(tx, ids, oldest.id)
    await tx.update(chatQuestion).set({ issueId: oldest.id }).where(inArray(chatQuestion.issueId, ids))
    await moveNews(tx, issues, oldest.id)
    await tx.delete(issue).where(
      inArray(
        issue.id,
        others.map(({ id }) => id),
      ),
    )
  })

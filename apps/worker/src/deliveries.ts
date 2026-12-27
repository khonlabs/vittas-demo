import { type Database, schema } from '@vitthas/postgres'
import { and, eq, inArray, isNotNull, ne, or } from 'drizzle-orm'

const { alertRuleDestination, delivery, destination, organizationMember, usageLimitDestination } = schema

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

type Queued = { alertNoticeId: string; ruleId: string } | { usageNoticeId: string; organizationId: string }

const chosenFor = (tx: Transaction, queued: Queued) =>
  'ruleId' in queued
    ? tx
        .select({ id: alertRuleDestination.destinationId })
        .from(alertRuleDestination)
        .where(eq(alertRuleDestination.ruleId, queued.ruleId))
    : tx
        .select({ id: usageLimitDestination.destinationId })
        .from(usageLimitDestination)
        .where(eq(usageLimitDestination.organizationId, queued.organizationId))

/**
 * Queues a notice for each webhook and address it goes to, and for each person when it goes to everyone.
 * Runs in the transaction that saves the notice, so there is never one that nobody gets.
 */
export async function queueDeliveries(tx: Transaction, queued: Queued, now: Date) {
  const recipients = await tx
    .select({ destinationId: destination.id, userId: organizationMember.userId })
    .from(destination)
    .leftJoin(
      organizationMember,
      and(
        eq(destination.kind, 'everyone'),
        eq(organizationMember.organizationId, destination.organizationId),
        eq(organizationMember.alertEmails, true),
      ),
    )
    .where(
      and(
        inArray(destination.id, chosenFor(tx, queued)),
        // Everyone in the organization may have turned the emails off
        or(ne(destination.kind, 'everyone'), isNotNull(organizationMember.userId)),
      ),
    )
  if (recipients.length === 0) return
  const about =
    'ruleId' in queued ? { alertNoticeId: queued.alertNoticeId } : { usageNoticeId: queued.usageNoticeId }
  await tx.insert(delivery).values(recipients.map((to) => ({ ...to, ...about, nextAttemptAt: now })))
}

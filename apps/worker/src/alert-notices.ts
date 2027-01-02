import type { AlertNotice } from '@vittas/contracts'
import { schema, type Transaction } from '@vittas/postgres'
import { and, eq } from 'drizzle-orm'
import { queueDeliveries } from './deliveries'

const { alertNotice, alertRule, project } = schema

type Rule = Pick<typeof alertRule.$inferSelect, 'id' | 'organizationId' | 'watchingSince'>

/**
 * Keeps the rule and the project as they are until the transaction ends. False when one of them changed since it was read:
 * the rule was turned off, deleted or is about something else, or the project went to an organization that never asked for it.
 */
export async function stillWatches(tx: Transaction, rule: Rule, projectId: string) {
  const [watched] = await tx
    .select({ id: project.id })
    .from(project)
    .where(and(eq(project.id, projectId), eq(project.organizationId, rule.organizationId)))
    .for('share')
  if (!watched) return false
  const [current] = await tx
    .select({ enabled: alertRule.enabled, watchingSince: alertRule.watchingSince })
    .from(alertRule)
    .where(eq(alertRule.id, rule.id))
    .for('update')
  return current?.enabled === true && current.watchingSince.getTime() === rule.watchingSince.getTime()
}

type NewNotice = { ruleId: string; projectId: string; incidentId?: string; notice: AlertNotice }

/** Saves a message together with everyone it goes to, so there is never one that nobody gets */
export async function saveNotice(tx: Transaction, { ruleId, notice, ...about }: NewNotice) {
  const [saved] = await tx
    .insert(alertNotice)
    .values({ ruleId, event: notice.event, notice, ...about })
    .returning({ id: alertNotice.id })
  const { id } = saved!
  await queueDeliveries(tx, { alertNoticeId: id, ruleId }, new Date())
  return id
}

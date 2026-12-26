import { DeliveryError, SEND_TIMEOUT_MS, sendAlert, type Sender, sendUsageNotice } from '@vitthas/alerts'
import { EmailSetting } from '@vitthas/contracts'
import { type Database, schema } from '@vitthas/postgres'
import { and, asc, eq, exists, inArray, lte, not, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Job, JobContext } from '../job'

const { notificationDelivery, usageNotice } = schema

/** Sends this many alerts at a time, so a round ends within SEND_TIMEOUT_MS and the worker can stop in time */
const BATCH = 10
/** Adds up to over 2 hours. Later than that, the message is old news. */
const MAX_ATTEMPTS = 12
const FIRST_RETRY_MS = 10_000
const LONGEST_RETRY_MS = 30 * 60_000
/** No result after this long means the worker that was sending stopped halfway */
const LEASE_MS = 2 * SEND_TIMEOUT_MS

const retryAfter = (attempts: number) => Math.min(FIRST_RETRY_MS * 2 ** (attempts - 1), LONGEST_RETRY_MS)

type Result = Partial<Pick<typeof usageNotice.$inferInsert, keyof ReturnType<typeof schema.delivery>>>

/** A message that is due, whatever it is about. `id` stays the same on every attempt. */
type Message = {
  id: string
  attempts: number
  send(sender: Sender): Promise<void>
  save(result: Result): Promise<unknown>
}

/** Takes messages for this worker until the lease ends */
const claimed = (table: typeof notificationDelivery | typeof usageNotice, now: number) => ({
  attempts: sql`${table.attempts} + 1`,
  nextAttemptAt: new Date(now + LEASE_MS),
})
const isDue = (table: typeof notificationDelivery | typeof usageNotice, now: number) =>
  and(eq(table.status, 'pending'), lte(table.nextAttemptAt, new Date(now)))

/** A recovery message waits until the first message of the same incident is out. */
async function claimAlerts(postgres: Database, now: number): Promise<Message[]> {
  const first = alias(notificationDelivery, 'first')
  const due = postgres
    .select({ id: notificationDelivery.id })
    .from(notificationDelivery)
    .where(
      and(
        isDue(notificationDelivery, now),
        or(
          eq(notificationDelivery.event, 'firing'),
          not(
            exists(
              postgres
                .select({ id: first.id })
                .from(first)
                .where(
                  and(
                    eq(first.incidentId, notificationDelivery.incidentId),
                    eq(first.event, 'firing'),
                    eq(first.status, 'pending'),
                  ),
                ),
            ),
          ),
        ),
      ),
    )
    .orderBy(asc(notificationDelivery.createdAt))
    .limit(BATCH)
    .for('update', { skipLocked: true })
  const taken = await postgres
    .update(notificationDelivery)
    .set(claimed(notificationDelivery, now))
    .where(inArray(notificationDelivery.id, due))
    .returning({ id: notificationDelivery.id })
  if (taken.length === 0) return []
  const rows = await postgres.query.notificationDelivery.findMany({
    where: { id: { in: taken.map((row) => row.id) } },
    with: { incident: { with: { rule: { columns: { channel: true, target: true } } } } },
  })
  return rows.map(({ id, attempts, notice, incident }) => ({
    id,
    attempts,
    send: (sender) => sendAlert(incident.rule, id, notice, sender),
    save: (result) =>
      postgres.update(notificationDelivery).set(result).where(eq(notificationDelivery.id, id)),
  }))
}

/** An organization has a few of these in a month, so all that are due go out together. */
async function claimUsageNotices(postgres: Database, now: number): Promise<Message[]> {
  const taken = await postgres
    .update(usageNotice)
    .set(claimed(usageNotice, now))
    .where(isDue(usageNotice, now))
    .returning({ id: usageNotice.id })
  if (taken.length === 0) return []
  const rows = await postgres.query.usageNotice.findMany({
    where: { id: { in: taken.map((row) => row.id) } },
    with: { limit: { columns: { channel: true, target: true } } },
  })
  return rows.flatMap(({ id, attempts, notice, limit: { channel, target } }) =>
    // Turning messages off removes the ones that wait, so this is only one that was claimed just before that
    channel && target
      ? {
          id,
          attempts,
          send: (sender) => sendUsageNotice({ channel, target }, id, notice, sender),
          save: (result) => postgres.update(usageNotice).set(result).where(eq(usageNotice.id, id)),
        }
      : [],
  )
}

async function deliver({ log }: JobContext, sender: Sender, { id, attempts, send, save }: Message) {
  try {
    await send(sender)
  } catch (error) {
    log.warn('Message delivery failed', { deliveryId: id, attempts, error })
    const lastError =
      error instanceof DeliveryError
        ? error.message
        : "The system couldn't send the message. Check the worker log."
    await save(
      attempts >= MAX_ATTEMPTS
        ? { status: 'failed', lastError }
        : { nextAttemptAt: new Date(Date.now() + retryAfter(attempts)), lastError },
    )
    return
  }
  await save({ status: 'sent', sentAt: new Date(), lastError: null })
}

/** Sends messages that are due. Failed ones are retried with longer and longer pauses. */
export const deliverNotifications: Job = {
  name: 'deliver-notifications',
  everyMs: 5_000,
  async run(context) {
    const { postgres, settings, publicUrl } = context
    const now = Date.now()
    const messages = (
      await Promise.all([claimAlerts(postgres, now), claimUsageNotices(postgres, now)])
    ).flat()
    if (messages.length === 0) return
    const email = await settings.read(EmailSetting)
    await Promise.all(messages.map((message) => deliver(context, { email, publicUrl }, message)))
  },
}

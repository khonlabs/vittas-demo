import {
  DeliveryError,
  type Notice,
  type Recipient,
  SEND_TIMEOUT_MS,
  type Sender,
  sendNotice,
} from '@vittas/alerts'
import { EmailSetting } from '@vittas/contracts'
import { type Database, ownedByOperator, schema } from '@vittas/postgres'
import { outbound } from '@vittas/runtime'
import { and, asc, eq, exists, inArray, lte, not, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Job, JobContext } from '../job'

const { alertNotice, delivery } = schema

/** Sends this many messages at a time, so a round ends within SEND_TIMEOUT_MS and the worker can stop in time */
const BATCH = 10
/** Adds up to over 2 hours. Later than that, the message is old news. */
const MAX_ATTEMPTS = 12
const FIRST_RETRY_MS = 10_000
const LONGEST_RETRY_MS = 30 * 60_000
/** No result after this long means the worker that was sending stopped halfway */
const LEASE_MS = 2 * SEND_TIMEOUT_MS

const retryAfter = (attempts: number) => Math.min(FIRST_RETRY_MS * 2 ** (attempts - 1), LONGEST_RETRY_MS)

/** A message that things are back to normal waits until the first message of the incident is done at the same place. */
function waitsForFirst(postgres: Database) {
  const first = alias(delivery, 'first')
  const firstNotice = alias(alertNotice, 'first_notice')
  return exists(
    postgres
      .select({ id: first.id })
      .from(first)
      .innerJoin(firstNotice, eq(firstNotice.id, first.alertNoticeId))
      .where(
        and(
          eq(alertNotice.event, 'recovered'),
          eq(firstNotice.event, 'firing'),
          eq(firstNotice.incidentId, alertNotice.incidentId),
          eq(first.status, 'pending'),
          eq(first.destinationId, delivery.destinationId),
          sql`${first.userId} is not distinct from ${delivery.userId}`,
        ),
      ),
  )
}

/** Takes the messages that are due for this worker until the lease ends. */
async function claim(postgres: Database, now: number) {
  const due = postgres
    .select({ id: delivery.id })
    .from(delivery)
    .leftJoin(alertNotice, eq(alertNotice.id, delivery.alertNoticeId))
    .where(
      and(
        eq(delivery.status, 'pending'),
        lte(delivery.nextAttemptAt, new Date(now)),
        not(waitsForFirst(postgres)),
      ),
    )
    .orderBy(asc(delivery.createdAt))
    .limit(BATCH)
    .for('update', { of: delivery, skipLocked: true })
  const taken = await postgres
    .update(delivery)
    .set({ attempts: sql`${delivery.attempts} + 1`, nextAttemptAt: new Date(now + LEASE_MS) })
    .where(inArray(delivery.id, due))
    .returning({ id: delivery.id })
  if (taken.length === 0) return []
  return postgres.query.delivery.findMany({
    where: { id: { in: taken.map((row) => row.id) } },
    with: {
      alertNotice: { columns: { notice: true } },
      usageNotice: { columns: { notice: true } },
      user: { columns: { email: true } },
      destination: {
        with: {
          organization: {
            columns: { id: true, name: true },
            with: { members: { columns: { userId: true }, where: { alertEmails: true } } },
          },
        },
      },
    },
  })
}

type Claimed = Awaited<ReturnType<typeof claim>>[number]

/** Null when it went to everyone, and this person left or turned the emails off since then. */
function recipientOf({
  destination: { kind, target, organization },
  userId,
  user,
}: Claimed): Recipient | null {
  switch (kind) {
    case 'webhook':
    case 'email':
      return { channel: kind, target: target! }
    case 'everyone':
      return user && organization.members.some((member) => member.userId === userId)
        ? { channel: 'email', target: user.email, everyoneIn: organization.name }
        : null
  }
}

async function deliver({ postgres, log }: JobContext, sender: Omit<Sender, 'fetch'>, claimed: Claimed) {
  const { id, attempts } = claimed
  const isThis = eq(delivery.id, id)
  const recipient = recipientOf(claimed)
  if (!recipient) {
    await postgres.delete(delivery).where(isThis)
    return
  }
  const notice: Notice = (claimed.alertNotice ?? claimed.usageNotice)!.notice
  const isTrusted = await ownedByOperator(postgres, claimed.destination.organization.id)
  try {
    await sendNotice(recipient, id, notice, { ...sender, fetch: outbound(isTrusted) })
  } catch (error) {
    log.warn('Message delivery failed', { deliveryId: id, attempts, error })
    const lastError =
      error instanceof DeliveryError
        ? error.message
        : "The system couldn't send the message. Check the worker log."
    await postgres
      .update(delivery)
      .set(
        attempts >= MAX_ATTEMPTS
          ? { status: 'failed', lastError }
          : { nextAttemptAt: new Date(Date.now() + retryAfter(attempts)), lastError },
      )
      .where(isThis)
    return
  }
  await postgres.update(delivery).set({ status: 'sent', sentAt: new Date(), lastError: null }).where(isThis)
}

/** Sends messages that are due. Failed ones are retried with longer and longer pauses. */
export const deliverNotifications: Job = {
  name: 'deliver-notifications',
  everyMs: 5_000,
  async run(context) {
    const { postgres, settings, publicUrl } = context
    const claimed = await claim(postgres, Date.now())
    if (claimed.length === 0) return
    const email = await settings.read(EmailSetting)
    await Promise.all(claimed.map((message) => deliver(context, { email, publicUrl }, message)))
  },
}

import { DeliveryError, type Notice, type Recipient, SEND_TIMEOUT_MS, sendNotice } from '@vittas/alerts'
import { cleanText, EmailSetting } from '@vittas/contracts'
import { type Database, ownedByOperator, schema } from '@vittas/postgres'
import { outbound } from '@vittas/runtime'
import { and, asc, type Column, eq, exists, lt, lte, not, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Job, JobContext } from '../job'
import { workThrough } from '../work-through'

const { alertIncident, alertNotice, delivery, destination } = schema

const EVERY_MS = 5_000
/** Sending is mostly waiting. When the worker stops, every message that is being sent ends within SEND_TIMEOUT_MS. */
const AT_ONCE = 50
/** An organization can have any number of places that don't answer, and leaves the rest for the others */
const AT_ONCE_PER_ORGANIZATION = 25
/** A place that doesn't answer keeps these busy, and leaves the rest for messages to other places */
const AT_ONCE_PER_DESTINATION = 5
/** Adds up to over 2 hours. Later than that, the message is old news. One that is refused for good gets a single try. */
const MAX_ATTEMPTS = 30
const FIRST_RETRY_MS = 10_000
/** Newer messages of the rule wait for this one, so they must not wait long once the place is back */
const LONGEST_RETRY_MS = 5 * 60_000
/** No result after this long means the worker that was sending stopped halfway */
const LEASE_MS = 2 * SEND_TIMEOUT_MS

const retryAfter = (attempts: number) => Math.min(FIRST_RETRY_MS * 2 ** (attempts - 1), LONGEST_RETRY_MS)

const isSame = (a: Column, b: Column) => sql`${a} is not distinct from ${b}`

/**
 * What one rule says about one project or address arrives in the order it happened, and so does what is said about a
 * monthly limit. So the last message that somebody has is always true, also after the place was down for a while.
 */
function waitsForEarlier(postgres: Database) {
  const earlier = alias(delivery, 'earlier')
  const earlierNotice = alias(alertNotice, 'earlier_notice')
  const earlierIncident = alias(alertIncident, 'earlier_incident')
  return exists(
    postgres
      .select({ id: earlier.id })
      .from(earlier)
      .leftJoin(earlierNotice, eq(earlierNotice.id, earlier.alertNoticeId))
      .leftJoin(earlierIncident, eq(earlierIncident.id, earlierNotice.incidentId))
      .where(
        and(
          eq(earlier.status, 'pending'),
          // The ID starts with the time it was made
          lt(earlier.id, delivery.id),
          eq(earlier.destinationId, delivery.destinationId),
          isSame(earlier.userId, delivery.userId),
          // A message about the monthly limit has none of these
          isSame(earlierIncident.ruleId, alertIncident.ruleId),
          isSame(earlierIncident.projectId, alertIncident.projectId),
          isSame(earlierIncident.checkId, alertIncident.checkId),
        ),
      ),
  )
}

const isDue = () => and(eq(delivery.status, 'pending'), lte(delivery.nextAttemptAt, new Date()))

/** First attempts come before retries, because a place that failed is likely to fail again */
const dueMessages = (postgres: Database) =>
  postgres
    .select({
      id: delivery.id,
      destinationId: delivery.destinationId,
      organizationId: destination.organizationId,
    })
    .from(delivery)
    .innerJoin(destination, eq(destination.id, delivery.destinationId))
    .leftJoin(alertNotice, eq(alertNotice.id, delivery.alertNoticeId))
    .leftJoin(alertIncident, eq(alertIncident.id, alertNotice.incidentId))
    .where(and(isDue(), not(waitsForEarlier(postgres))))
    .orderBy(asc(delivery.attempts), asc(delivery.id))

/** Takes a message for this worker until the lease ends. Nothing when another worker was faster. */
async function claim(postgres: Database, id: string) {
  const taken = await postgres
    .update(delivery)
    .set({ attempts: sql`${delivery.attempts} + 1`, nextAttemptAt: new Date(Date.now() + LEASE_MS) })
    .where(and(eq(delivery.id, id), isDue()))
    .returning({ id: delivery.id })
  if (taken.length === 0) return undefined
  return postgres.query.delivery.findFirst({
    where: { id },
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

type Claimed = NonNullable<Awaited<ReturnType<typeof claim>>>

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

async function send({ postgres, settings, publicUrl }: JobContext, recipient: Recipient, claimed: Claimed) {
  const notice: Notice = (claimed.alertNotice ?? claimed.usageNotice)!.notice
  const isTrusted = await ownedByOperator(postgres, claimed.destination.organization.id)
  const email = recipient.channel === 'email' ? await settings.read(EmailSetting) : null
  await sendNotice(recipient, claimed.id, notice, { email, publicUrl, fetch: outbound(isTrusted) })
}

async function deliver(context: JobContext, id: string) {
  const { postgres, log } = context
  const claimed = await claim(postgres, id)
  if (!claimed) return
  const isThis = eq(delivery.id, id)
  const recipient = recipientOf(claimed)
  if (!recipient) {
    await postgres.delete(delivery).where(isThis)
    return
  }
  const { attempts } = claimed
  try {
    await send(context, recipient, claimed)
  } catch (error) {
    log.warn('Message delivery failed', { deliveryId: id, attempts, error })
    const isKnown = error instanceof DeliveryError
    const lastError = isKnown
      ? cleanText(error.message)
      : "The system couldn't send the message. Check the worker log."
    await postgres
      .update(delivery)
      .set(
        attempts >= MAX_ATTEMPTS || (isKnown && error.isFinal)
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
  everyMs: EVERY_MS,
  run: (context) =>
    workThrough({
      due: () => dueMessages(context.postgres),
      work: ({ id }) => deliver(context, id),
      atOnce: AT_ONCE,
      limits: [
        { groupOf: ({ organizationId }) => organizationId, atOnce: AT_ONCE_PER_ORGANIZATION },
        { groupOf: ({ destinationId }) => destinationId, atOnce: AT_ONCE_PER_DESTINATION },
      ],
      everyMs: EVERY_MS,
      signal: context.signal,
      doneUntil: context.doneUntil,
    }),
}

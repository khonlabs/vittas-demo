import type { Delivery } from '@vitthas/contracts'
import type { schema } from '@vitthas/postgres'

type Saved = Pick<typeof schema.usageNotice.$inferSelect, 'status' | 'sentAt' | 'nextAttemptAt' | 'lastError'>

/** How a message went, for every kind of message that the worker delivers. */
export const toDelivery = ({ status, sentAt, nextAttemptAt, lastError }: Saved): Delivery => ({
  status,
  sentAt: sentAt?.getTime() ?? null,
  nextAttemptAt: status === 'pending' ? nextAttemptAt.getTime() : null,
  error: lastError,
})

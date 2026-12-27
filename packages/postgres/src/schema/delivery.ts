import { DeliveryStatusSchema } from '@vitthas/contracts'
import { sql } from 'drizzle-orm'
import { check, index, integer, pgEnum, snakeCase, text, uuid } from 'drizzle-orm/pg-core'
import { user } from './account'
import { alertNotice } from './alert'
import { createdAt, id, time } from './columns'
import { destination } from './destination'
import { usageNotice } from './usage'

export const deliveryStatus = pgEnum('delivery_status', DeliveryStatusSchema.enum)

/**
 * The queue of every message that has to arrive, with one row for each place or person it goes to.
 * Saved together with its notice, so nothing is lost when the process stops halfway.
 */
export const delivery = snakeCase.table(
  'delivery',
  {
    /** Stays the same on every attempt, so the receiver can drop a duplicate */
    id: id(),
    alertNoticeId: uuid().references(() => alertNotice.id, { onDelete: 'cascade' }),
    usageNoticeId: uuid().references(() => usageNotice.id, { onDelete: 'cascade' }),
    destinationId: uuid()
      .notNull()
      .references(() => destination.id, { onDelete: 'cascade' }),
    /** Who gets this one, when it goes to everyone. A person whose address doesn't work holds nobody else up. */
    userId: uuid().references(() => user.id, { onDelete: 'cascade' }),
    status: deliveryStatus().notNull().default('pending'),
    attempts: integer().notNull().default(0),
    /** While sending, this is when the current sender counts as gone */
    nextAttemptAt: time().notNull().defaultNow(),
    lastError: text(),
    sentAt: time(),
    createdAt: createdAt(),
  },
  (table) => [
    index().on(table.status, table.nextAttemptAt),
    index().on(table.alertNoticeId),
    index().on(table.usageNoticeId),
    index().on(table.destinationId),
    index().on(table.userId),
    check('delivery_of_one_notice', sql`num_nonnulls(${table.alertNoticeId}, ${table.usageNoticeId}) = 1`),
  ],
)

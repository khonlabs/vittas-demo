import type { UsageNotice, UsagePercent } from '@vitthas/contracts'
import { bigint, index, integer, jsonb, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core'
import { alertChannel, delivery } from './alert'
import { createdAt, id, updatedAt } from './columns'
import { organization } from './organization'

const byteCount = () => bigint({ mode: 'number' }).notNull()

/** How much an organization wants to store in a month. Only for the page and for messages, ingest never reads it. */
export const usageLimit = snakeCase.table('usage_limit', {
  organizationId: uuid()
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  limitBytes: byteCount(),
  /** The shares of the limit that send a message */
  percents: integer().$type<UsagePercent>().array().notNull(),
  /** Null when nobody wants messages */
  channel: alertChannel(),
  target: text(),
  updatedAt: updatedAt(),
})

/** Messages about a limit, and the delivery queue for them. Removing the limit also removes the ones that were not sent yet. */
export const usageNotice = snakeCase.table(
  'usage_notice',
  {
    id: id(),
    organizationId: uuid()
      .notNull()
      .references(() => usageLimit.organizationId, { onDelete: 'cascade' }),
    month: text().notNull(),
    /** A part of the key, because a changed limit starts over */
    limitBytes: byteCount(),
    percent: integer().$type<UsagePercent>().notNull(),
    /** The content is stored when it happens, so the same id always means the same message */
    notice: jsonb().$type<UsageNotice>().notNull(),
    ...delivery(),
    createdAt: createdAt(),
  },
  (table) => [
    // Whoever checks first sends it, so two workers never send the same message twice
    unique().on(table.organizationId, table.month, table.limitBytes, table.percent),
    index().on(table.status, table.nextAttemptAt),
  ],
)

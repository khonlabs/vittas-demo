import type { UsageNotice, UsagePercent } from '@vitthas/contracts'
import { bigint, index, integer, jsonb, primaryKey, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core'
import { createdAt, id, updatedAt } from './columns'
import { destination } from './destination'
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
  updatedAt: updatedAt(),
})

const limitId = () =>
  uuid()
    .notNull()
    .references(() => usageLimit.organizationId, { onDelete: 'cascade' })

/** Without any, nobody wants messages about the limit */
export const usageLimitDestination = snakeCase.table(
  'usage_limit_destination',
  {
    organizationId: limitId(),
    destinationId: uuid()
      .notNull()
      .references(() => destination.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.destinationId] }),
    index().on(table.destinationId),
  ],
)

/** What was told about a limit. Who gets it is in `delivery`. Removing the limit also removes the messages that were not sent yet. */
export const usageNotice = snakeCase.table(
  'usage_notice',
  {
    id: id(),
    organizationId: limitId(),
    month: text().notNull(),
    /** A part of the key, because a changed limit starts over */
    limitBytes: byteCount(),
    percent: integer().$type<UsagePercent>().notNull(),
    /** The content is stored when it happens, so every attempt sends the same message */
    notice: jsonb().$type<UsageNotice>().notNull(),
    createdAt: createdAt(),
  },
  // Whoever checks first sends it, so two workers never send the same message twice
  (table) => [unique().on(table.organizationId, table.month, table.limitBytes, table.percent)],
)

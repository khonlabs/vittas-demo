import { DestinationKindSchema } from '@vitthas/contracts'
import { sql } from 'drizzle-orm'
import { index, pgEnum, snakeCase, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { user } from './account'
import { createdAt, id, updatedAt } from './columns'
import { organization } from './organization'

export const destinationKind = pgEnum('destination_kind', DestinationKindSchema.enum)

/** A place where messages of an organization go. Rules point here, so a new webhook address is changed once and not in every rule. */
export const destination = snakeCase.table(
  'destination',
  {
    id: id(),
    organizationId: uuid()
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    kind: destinationKind().notNull(),
    /** Only a webhook has one. The others are named after who gets the message. */
    name: text(),
    /** The URL or address. Null for everyone, whose addresses come from the members at that moment. */
    target: text(),
    createdBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index().on(table.organizationId),
    uniqueIndex('destination_everyone')
      .on(table.organizationId)
      .where(sql`${table.kind} = 'everyone'`),
  ],
)

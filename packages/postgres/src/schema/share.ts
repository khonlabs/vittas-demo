import type { SharedContent } from '@vitthas/contracts'
import { index, jsonb, snakeCase, text, uuid } from 'drizzle-orm/pg-core'
import { user } from './account'
import { createdAt, id, time } from './columns'
import { project } from './project'

/** A copy of one page that anyone with its link can read until it expires. The link is not stored, it is made from the ID and VITTHAS_SECRET. */
export const shareLink = snakeCase.table(
  'share_link',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    content: jsonb().$type<SharedContent>().notNull(),
    createdBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    expiresAt: time().notNull(),
  },
  (table) => [index().on(table.projectId), index().on(table.expiresAt)],
)

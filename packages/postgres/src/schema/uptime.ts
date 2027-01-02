import type { UptimeCheckInput } from '@vittas/contracts'
import {
  boolean,
  doublePrecision,
  index,
  integer,
  primaryKey,
  snakeCase,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import { user } from './account'
import { createdAt, id, time } from './columns'
import { project } from './project'

/** An address that the worker calls again and again */
export const uptimeCheck = snakeCase.table(
  'uptime_check',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    url: text().notNull(),
    intervalMinutes: integer().$type<UptimeCheckInput['intervalMinutes']>().notNull(),
    nextCheckAt: time().notNull().defaultNow(),
    /** The first failed check of the outage that is still going on. Null until the check after it failed too. */
    downSince: time(),
    createdBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.projectId, table.url), index().on(table.nextCheckAt)],
)

/** How one check went. A few rows a minute that are deleted after a week, so they don't need ClickHouse. */
export const uptimeResult = snakeCase.table(
  'uptime_result',
  {
    checkId: uuid()
      .notNull()
      .references(() => uptimeCheck.id, { onDelete: 'cascade' }),
    checkedAt: time().notNull(),
    up: boolean().notNull(),
    /** Null when no answer came */
    statusCode: integer(),
    durationMs: doublePrecision(),
    /** Why no answer came */
    error: text(),
  },
  (table) => [primaryKey({ columns: [table.checkId, table.checkedAt] })],
)

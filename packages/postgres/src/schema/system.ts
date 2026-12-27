import { sql } from 'drizzle-orm'
import { bigint, boolean, check, integer, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core'
import { time, updatedAt } from './columns'
import { organization } from './organization'

/**
 * Settings of the whole instance, such as email, or of one organization, such as its AI key.
 * Read and write through `createSettings`, which encrypts every value.
 */
export const setting = snakeCase.table(
  'setting',
  {
    /** null for the whole instance */
    organizationId: uuid().references(() => organization.id, { onDelete: 'cascade' }),
    key: text().notNull(),
    value: text().notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [unique().on(table.organizationId, table.key).nullsNotDistinct()],
)

/**
 * How long telemetry is kept. One row, which only exists once somebody changed the defaults.
 * Not a `setting`, because those are forgotten when VITTHAS_SECRET changes, and going back to the defaults here would delete data.
 */
export const retention = snakeCase.table(
  'retention',
  {
    id: boolean().primaryKey().default(true),
    detailDays: integer().notNull(),
    numberDays: integer().notNull(),
    /** Null for half of the disk */
    maxBytes: bigint({ mode: 'number' }),
    updatedAt: updatedAt(),
  },
  (table) => [check('retention_has_one_row', sql`${table.id}`)],
)

/** Telemetry that came back from an export. Its age counts from the import, or it would be deleted right after it. */
export const telemetryImport = snakeCase.table('telemetry_import', {
  id: uuid().primaryKey().defaultRandom(),
  /** When the file was made, so everything in it is from before this moment */
  until: time().notNull(),
  importedAt: time().notNull().defaultNow(),
})

/** The latest result of each background job, to see which one stopped or failed */
export const jobState = snakeCase.table('job_state', {
  name: text().primaryKey(),
  lastStartedAt: time(),
  lastSucceededAt: time(),
  lastError: text(),
})

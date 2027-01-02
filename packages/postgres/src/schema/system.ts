import type { JobName } from '@vittas/contracts'
import { sql } from 'drizzle-orm'
import { bigint, boolean, check, integer, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core'
import { createdAt, id, time, updatedAt } from './columns'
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
 * Not a `setting`, because those are forgotten when VITTAS_SECRET changes, and going back to the defaults here would delete data.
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

/** Each time that days went before their time, because the disk was nearly full. Nobody would otherwise know why they are missing. */
export const earlyDeletion = snakeCase.table('early_deletion', {
  id: id(),
  /** Everything before this moment is gone */
  before: time().notNull(),
  bytes: bigint({ mode: 'number' }).notNull(),
  createdAt: createdAt(),
})

/**
 * How each job of the worker is doing. Without it, a worker that is down looks like one that has nothing to tell.
 * The worker itself says when a job is late, so whoever reads this needs to know nothing about how often each one runs.
 */
export const jobRun = snakeCase.table('job_run', {
  job: text().$type<JobName>().primaryKey(),
  /** Null until it ended well for the first time */
  succeededAt: time(),
  /** Something is wrong when it has not ended well again by then */
  lateAt: time().notNull(),
  /** Of the last run. Null when that one ended well. */
  error: text(),
})

/** Telemetry that came back from an export. Its age counts from the import, or it would be deleted right after it. */
export const telemetryImport = snakeCase.table('telemetry_import', {
  id: uuid().primaryKey().defaultRandom(),
  /** Whose telemetry it is. What every other project has goes on as before. */
  projects: uuid().array().notNull(),
  /** The telemetry is there before its projects, so what an import left behind can be told apart */
  isFinished: boolean().notNull().default(false),
  importedAt: time().notNull().defaultNow(),
})

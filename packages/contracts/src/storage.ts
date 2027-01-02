import { z } from 'zod'
import { BYTES_PER_GB } from './usage'

const DaysSchema = z
  .int({ error: 'Enter a whole number of days' })
  .min(1, 'Keep at least 1 day')
  .max(3650, 'Keep at most 3,650 days')

/** How long telemetry is kept, and how much disk it may use. Every project shares it, because they share the tables. */
export const RetentionSchema = z
  .object({
    /** For what people open one by one: requests, traces, errors and logs */
    detailDays: DaysSchema,
    /** For what charts and alerts are made of: metrics, and requests counted per minute */
    numberDays: DaysSchema,
    /** Null for half of the disk */
    maxBytes: z
      .int({ error: 'Enter the size as a number' })
      .min(BYTES_PER_GB, 'The size must be at least 1 GB')
      .nullable(),
  })
  .refine(({ detailDays, numberDays }) => numberDays >= detailDays, {
    path: ['numberDays'],
    error: 'Keep these at least as long as the requests they belong to',
  })
export type Retention = z.infer<typeof RetentionSchema>

export const DEFAULT_RETENTION: Retention = { detailDays: 30, numberDays: 90, maxBytes: null }

/** The tables of telemetry that are deleted by age. A new one needs its name here. */
export const StoredTableSchema = z.enum([
  'spans',
  'requests',
  'logs',
  'exceptions',
  'metric_points',
  'request_stats_1m',
])
export type StoredTable = z.infer<typeof StoredTableSchema>

/** What one table has of one day, or of one week. It can only be deleted as a whole. */
export const StoredPartSchema = z.object({
  table: StoredTableSchema,
  /** Both in epoch ms, at midnight in UTC */
  from: z.number(),
  to: z.number(),
  /** On the disk, after compression */
  bytes: z.number(),
})
export type StoredPart = z.infer<typeof StoredPartSchema>

/** The disk that telemetry is on, with everything else that is on it */
export const DiskSchema = z.object({
  totalBytes: z.number(),
  freeBytes: z.number(),
  /** What ClickHouse needs for a short time while it merges data, and gives back within about 8 minutes */
  leavingBytes: z.number(),
  /** With less than this free, ClickHouse stores nothing new. What is left is for deleting old days and for PostgreSQL. */
  stopBytes: z.number(),
})
export type Disk = z.infer<typeof DiskSchema>

/** Days that went although the settings would have kept them, because the disk was nearly full */
export const EarlyDeletionSchema = z.object({
  /** The last time it happened, in epoch ms */
  at: z.number(),
  /** Everything before this moment is gone, in epoch ms at midnight in UTC */
  before: z.number(),
  /** All of them together */
  bytes: z.number(),
})
export type EarlyDeletion = z.infer<typeof EarlyDeletionSchema>

/** Telemetry that came back from an export. It is as old as it was, so its age counts from the import. */
export const TelemetryImportSchema = z.object({
  /** IDs of the projects that it belongs to */
  projects: z.array(z.uuid()),
  /** In epoch ms */
  importedAt: z.number(),
})
export type TelemetryImport = z.infer<typeof TelemetryImportSchema>

/** What the person who installed Vittas sees before changing how long data is kept */
export const StorageSchema = z.object({
  retention: RetentionSchema,
  imports: z.array(TelemetryImportSchema),
  /** When it was measured, in epoch ms */
  at: z.number(),
  parts: z.array(StoredPartSchema),
  disk: DiskSchema,
  /** Of the last 30 days. Null when there was none. */
  earlyDeletion: EarlyDeletionSchema.nullable(),
})
export type Storage = z.infer<typeof StorageSchema>

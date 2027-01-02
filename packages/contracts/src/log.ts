import { LOG_LEVELS } from '@vittas/semantics'
import { z } from 'zod'
import { MomentSchema, ScopeQuerySchema, SearchTextSchema } from './common'
import { PageAddressSchema, pageSchema } from './page'

export const LogLevelSchema = z.enum(LOG_LEVELS)

/** Filters shared by the chart and the list, so both always show the same logs */
export const LogFilterSchema = z.object({
  /** Looks in the message, the attribute values and the logger name. A whole trace ID finds the logs of that request. */
  q: SearchTextSchema.optional(),
  /** This level and everything more serious */
  level: LogLevelSchema.optional(),
})
export type LogFilter = z.infer<typeof LogFilterSchema>

export const LogVolumeQuerySchema = ScopeQuerySchema.extend(LogFilterSchema.shape)
export type LogVolumeQuery = z.infer<typeof LogVolumeQuerySchema>

export const LogsQuerySchema = LogVolumeQuerySchema.extend({
  page: PageAddressSchema.optional(),
  /** The time range selected on the chart */
  from: MomentSchema.optional(),
  to: MomentSchema.optional(),
})
export type LogsQuery = z.infer<typeof LogsQuerySchema>

export const LogSchema = z.object({
  /** With decimals, because one request often writes several lines in the same millisecond */
  ts: z.number(),
  level: LogLevelSchema,
  service: z.string(),
  version: z.string(),
  environment: z.string(),
  /** Empty when the app did not name its logger */
  logger: z.string(),
  message: z.string(),
  /** Null when it was written outside a request or job */
  traceId: z.string().nullable(),
  spanId: z.string().nullable(),
  attributes: z.record(z.string(), z.string()),
})
export type Log = z.infer<typeof LogSchema>

/** An error that was thrown in the request that wrote a log */
export const LogErrorSchema = z.object({ fingerprint: z.string(), type: z.string() })
export type LogError = z.infer<typeof LogErrorSchema>

export const LogsPageSchema = pageSchema(LogSchema.extend({ requestError: LogErrorSchema.nullable() }))
export type LogsPage = z.infer<typeof LogsPageSchema>

/** How many logs were written in each period */
export const LogVolumeSchema = z.object({
  bucketMs: z.number(),
  /** A bar that ends after this doesn't have all of its numbers */
  completeUntil: z.number(),
  buckets: z.array(z.object({ ts: z.number(), count: z.number(), warnings: z.number(), errors: z.number() })),
})
export type LogVolume = z.infer<typeof LogVolumeSchema>

/** What one request or job wrote. `total` is higher than the logs shown when it wrote too many to show. */
export const TraceLogsSchema = z.object({ total: z.number(), items: z.array(LogSchema) })
export type TraceLogs = z.infer<typeof TraceLogsSchema>

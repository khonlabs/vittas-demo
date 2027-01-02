import { z } from 'zod'
import {
  MomentSchema,
  PeriodStatsSchema,
  ScopeQuerySchema,
  SearchTextSchema,
  StatsSchema,
  TimeByLayerSchema,
  WorkSchema,
} from './common'
import { DeploySchema } from './deploy'
import { PageAddressSchema, pageSchema } from './page'
import { TraceSummarySchema } from './trace'

export const RequestStatusSchema = z.enum(['ok', '4xx', 'error'])

/** Filters shared by the chart and the list, so both always show the same requests */
export const RequestFilterSchema = z.object({
  q: SearchTextSchema.optional(),
  status: RequestStatusSchema.optional(),
  route: z.string().optional(),
  method: z.string().optional(),
  /** The exact status code of the answer */
  code: z.coerce.number().int().optional(),
  version: z.string().optional(),
  framework: z.string().optional(),
})
export type RequestFilter = z.infer<typeof RequestFilterSchema>

export const TimelineQuerySchema = ScopeQuerySchema.extend(RequestFilterSchema.shape)
export type TimelineQuery = z.infer<typeof TimelineQuerySchema>

export const RequestsQuerySchema = TimelineQuerySchema.extend({
  sort: z.enum(['time', 'duration']).default('time'),
  order: z.enum(['asc', 'desc']).default('desc'),
  page: PageAddressSchema.optional(),
  /** The area selected on the chart: a time range and a latency range */
  from: MomentSchema.optional(),
  to: MomentSchema.optional(),
  min: z.coerce.number().optional(),
  max: z.coerce.number().optional(),
})
export type RequestsQuery = z.infer<typeof RequestsQuerySchema>

export const RequestsPageSchema = pageSchema(TraceSummarySchema)
export type RequestsPage = z.infer<typeof RequestsPageSchema>

export const BucketSchema = z.object({
  ts: z.number(),
  count: z.number(),
  errors: z.number(),
  /** Null when that period has no requests */
  p50: z.number().nullable(),
  p95: z.number().nullable(),
  p99: z.number().nullable(),
})
export type Bucket = z.infer<typeof BucketSchema>

/** Stats per period and the deploys that happened in the same time */
export const TimelineSchema = z.object({
  buckets: z.array(BucketSchema),
  bucketMs: z.number(),
  /** A bar that ends after this doesn't have all of its numbers */
  completeUntil: z.number(),
  deploys: z.array(DeploySchema),
})
export type Timeline = z.infer<typeof TimelineSchema>

/** How requests were answered, by the first digit of the status. Without one they are in none of these: background jobs, and requests whose caller left. */
export const AnswersSchema = z.object({
  success: z.number(),
  redirect: z.number(),
  clientError: z.number(),
  serverError: z.number(),
})
export type Answers = z.infer<typeof AnswersSchema>

/** How many bytes the bodies of requests and answers had */
export const TransferSchema = z.object({
  received: z.number(),
  sent: z.number(),
  /** Not every app says how big its answers are, and no app knows it for a stream. These are the requests in `sent`. */
  measured: z.number(),
})
export type Transfer = z.infer<typeof TransferSchema>

/** Up and down are more than chance. Anything else is the same, also when nobody can tell. */
export const ChangeSchema = z.enum(['up', 'down', 'same'])
export type Change = z.infer<typeof ChangeSchema>

export const ChangesSchema = z.object({ count: ChangeSchema, errorRate: ChangeSchema, p95: ChangeSchema })
export type Changes = z.infer<typeof ChangesSchema>

/** The numbers of a period, and what to compare them with */
export const ComparedStatsSchema = z.object({
  stats: PeriodStatsSchema,
  /** The period before, equally long. Null when the data does not go back far enough, or without requests in it. */
  previous: StatsSchema.extend({
    /** What changed since then */
    changes: ChangesSchema,
  }).nullable(),
  /** What is counted here. Jobs when nothing else happened in the period. */
  work: WorkSchema,
  /** How many there were of the other kind, which are in none of these numbers */
  leftOut: z.number(),
})
export type ComparedStats = z.infer<typeof ComparedStatsSchema>

export const TrafficSchema = ComparedStatsSchema.extend({
  /** How long the period is, to tell how many requests there were per minute */
  minutes: z.number(),
  buckets: z.array(z.object({ ts: z.number(), answers: AnswersSchema, transfer: TransferSchema })),
  bucketMs: z.number(),
  /** A bar that ends after this doesn't have all of its numbers */
  completeUntil: z.number(),
})
export type Traffic = z.infer<typeof TrafficSchema>

/** Where the time of a typical and of a slow request went, per period */
export const TimeSpentSchema = z.object({
  buckets: z.array(z.object({ ts: z.number(), count: z.number(), layers: TimeByLayerSchema })),
  bucketMs: z.number(),
  /** A bar that ends after this doesn't have all of its numbers */
  completeUntil: z.number(),
})
export type TimeSpent = z.infer<typeof TimeSpentSchema>

/** Dots on the chart, one per request. Stored as columns to keep them small and quick to draw. */
export const PointsSchema = z.object({
  /** All requests. More than the dots when there are too many to draw. */
  total: z.number(),
  routes: z.array(z.string()),
  id: z.array(z.string()),
  ts: z.array(z.number()),
  duration: z.array(z.number()),
  /** Index in routes */
  route: z.array(z.number()),
  failed: z.array(z.boolean()),
  /** With too many to draw, how many requests a dot stands for next to the others. Fewer for the failed and slowest ones, which get more dots. */
  standsFor: z.array(z.number()),
})
export type Points = z.infer<typeof PointsSchema>

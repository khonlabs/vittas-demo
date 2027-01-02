import { LAYERS } from '@vittas/semantics'
import { z } from 'zod'

/*
 * Every time in the API is in milliseconds. A moment is epoch ms, a duration is ms and may have decimals.
 */

/**
 * PostgreSQL refuses text with a NUL, and JSON with half of an emoji. Apps send both, such as binary data in the
 * message of a driver. Each becomes the character for something that cannot be read.
 */
export const cleanText = (text: string) => text.toWellFormed().replaceAll('\0', '\uFFFD')

/** Text from outside that goes into a database */
export const TextSchema = z.string().overwrite(cleanText)

export const LayerSchema = z.enum(LAYERS)
export type Layer = z.infer<typeof LayerSchema>

/** Framework id sent by the adapter. Any value is allowed, so new adapters need no change to the system. */
export const FrameworkSchema = z.string()

/** Total self time of each layer, only for layers that used time */
export const LayerTimesSchema = z.partialRecord(LayerSchema, z.number())
export type LayerTimes = z.infer<typeof LayerTimesSchema>

/** Where the time of two requests goes that stand for many. Steps that run at the same time both count, so it can add up to more than the percentile. */
export const TimeByLayerSchema = z.object({
  /** A typical one. Empty without requests. */
  p50: LayerTimesSchema,
  /** A slow one. Null with too few requests to tell. */
  p95: LayerTimesSchema.nullable(),
})
export type TimeByLayer = z.infer<typeof TimeByLayerSchema>

/** Ranges that end now and move with the clock */
export const QuickRangeSchema = z.enum(['5m', '15m', '30m', '1h', '3h', '6h', '24h', '7d', '30d'])
export type QuickRange = z.infer<typeof QuickRangeSchema>

const MINUTE = 60_000
const YEAR = 366 * 24 * 60 * MINUTE

/** A moment that someone asks for. ClickHouse knows none after the year 2299. */
export const MomentSchema = z.coerce.number().int().min(0).max(Date.UTC(2299, 0))

/** Two points in time that stay where they are, such as `1766700000000-1766786400000` */
export const FixedRangeSchema = z.templateLiteral([z.int().min(0), '-', z.int().min(0)]).refine((range) => {
  const [from, to] = range.split('-').map(Number) as [number, number]
  return to - from >= MINUTE && to - from <= YEAR && MomentSchema.safeParse(to).success
}, 'A range is between a minute and a year long')
export type FixedRange = z.infer<typeof FixedRangeSchema>

export const RangeSchema = z.union([QuickRangeSchema, FixedRangeSchema])
export type Range = z.infer<typeof RangeSchema>

/** Also the limit of the fields that people type it in */
export const MAX_SEARCH_LENGTH = 200

/** What people look for in requests and logs */
export const SearchTextSchema = z.string().trim().max(MAX_SEARCH_LENGTH)

/** The time range, environment and service that every page filters by. Without an environment or a service, it is about all of them. */
export const ScopeQuerySchema = z.object({
  range: RangeSchema.default('6h'),
  environment: z.string().optional(),
  service: z.string().optional(),
})
export type ScopeQuery = z.infer<typeof ScopeQuerySchema>

/** What a service does for others. The two are never counted together, because a job is slow by nature and would hide a slow request. */
export const WorkSchema = z.enum(['requests', 'jobs'])
export type Work = z.infer<typeof WorkSchema>

/** The numbers of one or more requests */
export const StatsSchema = z.object({
  count: z.number(),
  p50: z.number(),
  p95: z.number(),
  p99: z.number(),
  /** A share from 0 to 1 */
  errorRate: z.number(),
})
export type Stats = z.infer<typeof StatsSchema>

/** The numbers of a period, which can be without requests. Nobody knows then how fast they are or how often they fail, and 0 would look like a healthy app. */
export const PeriodStatsSchema = StatsSchema.extend({
  p50: z.number().nullable(),
  p95: z.number().nullable(),
  p99: z.number().nullable(),
  errorRate: z.number().nullable(),
})
export type PeriodStats = z.infer<typeof PeriodStatsSchema>

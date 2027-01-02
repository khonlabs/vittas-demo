import { z } from 'zod'
import {
  FrameworkSchema,
  PeriodStatsSchema,
  SearchTextSchema,
  StatsSchema,
  TimeByLayerSchema,
} from './common'
import { ComparedStatsSchema, TimelineQuerySchema } from './request'
import { TraceSummarySchema } from './trace'

/** What a route is called */
export const RouteRefSchema = z.object({
  id: z.string(),
  method: z.string(),
  path: z.string(),
  service: z.string(),
})
export type RouteRef = z.infer<typeof RouteRefSchema>

/** To find one of many. Every word has to be in its method, its path or its service. */
export const RouteNamesQuerySchema = z.object({ q: SearchTextSchema.default('') })
export type RouteNamesQuery = z.infer<typeof RouteNamesQuerySchema>

export const RouteStatsSchema = StatsSchema.extend({
  ...RouteRefSchema.shape,
  framework: FrameworkSchema,
  layers: TimeByLayerSchema,
  trend: z.array(z.number().nullable()),
  /** Size of all answers together, in bytes. Null when none says how big it was. */
  sentBytes: z.number().nullable(),
  /** The answers that were streams, and how long they stayed open after they began. Null without any. */
  streams: z.object({ count: z.number(), p50: z.number(), longest: z.number() }).nullable(),
})
export type RouteStats = z.infer<typeof RouteStatsSchema>

/**
 * Routes that would only confuse next to the others have a list of their own. Only other services call the `internal`
 * ones, and the requests to `healthChecks` are not counted anywhere else.
 */
export const RouteGroupSchema = z.enum(['routes', 'internal', 'healthChecks'])
export type RouteGroup = z.infer<typeof RouteGroupSchema>

export const RoutesQuerySchema = TimelineQuerySchema.extend({
  list: RouteGroupSchema.default('routes'),
  /** What decides which ones are listed when there are too many */
  sort: z.enum(['count', 'errorRate', 'p50', 'p95', 'p99', 'sentBytes']).default('count'),
  order: z.enum(['asc', 'desc']).default('desc'),
})
export type RoutesQuery = z.infer<typeof RoutesQuerySchema>

export const RoutesSchema = z.object({
  /** The first ones of the list. A filter finds the others. */
  routes: z.array(RouteStatsSchema),
  /** How many of each list match the filters */
  counts: z.record(RouteGroupSchema, z.number()),
})
export type Routes = z.infer<typeof RoutesSchema>

export const RouteDetailSchema = z.object({
  route: RouteStatsSchema.extend(PeriodStatsSchema.shape).extend({ healthCheck: z.boolean() }),
  slowest: z.array(TraceSummarySchema),
  failed: z.array(TraceSummarySchema),
})
export type RouteDetail = z.infer<typeof RouteDetailSchema>

/** Every call to a service, and its own time without the services it calls */
export const ServiceWorkSchema = StatsSchema.extend({ layers: TimeByLayerSchema })
export type ServiceWork = z.infer<typeof ServiceWorkSchema>

export const ServiceNumbersSchema = z.object({
  service: z.string(),
  framework: FrameworkSchema,
  version: z.string(),
  /** Null without any in this period */
  requests: ServiceWorkSchema.nullable(),
  jobs: ServiceWorkSchema.nullable(),
})
export type ServiceNumbers = z.infer<typeof ServiceNumbersSchema>

export const OverviewSchema = ComparedStatsSchema.extend({
  /** Received in this period but not counted in anything above or below */
  healthChecks: z.object({ count: z.number(), failures: z.number() }),
  services: z.array(ServiceNumbersSchema),
})
export type Overview = z.infer<typeof OverviewSchema>

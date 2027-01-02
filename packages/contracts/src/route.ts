import { z } from 'zod'
import { FrameworkSchema, LayerTimesSchema, PeriodStatsSchema, StatsSchema } from './common'
import { ComparedStatsSchema } from './request'
import { TraceSummarySchema } from './trace'

export const RouteStatsSchema = StatsSchema.extend({
  id: z.string(),
  method: z.string(),
  path: z.string(),
  service: z.string(),
  framework: FrameworkSchema,
  layers: LayerTimesSchema,
  trend: z.array(z.number().nullable()),
  /** Size of all answers together, in bytes. Null when none says how big it was. */
  sentBytes: z.number().nullable(),
  /** The answers that were streams, and how long they stayed open after they began. Null without any. */
  streams: z.object({ count: z.number(), p50: z.number(), longest: z.number() }).nullable(),
  /** Its requests are not counted anywhere else */
  healthCheck: z.boolean(),
  /** Only other services call it, so the numbers of the whole system leave it out */
  internal: z.boolean(),
})
export type RouteStats = z.infer<typeof RouteStatsSchema>

export const RouteDetailSchema = z.object({
  route: RouteStatsSchema.extend(PeriodStatsSchema.shape),
  slowest: z.array(TraceSummarySchema),
  failed: z.array(TraceSummarySchema),
})
export type RouteDetail = z.infer<typeof RouteDetailSchema>

export const OverviewSchema = ComparedStatsSchema.extend({
  /** Received in this period but not counted in anything above or below */
  healthChecks: z.object({ count: z.number(), failures: z.number() }),
  services: z.array(
    StatsSchema.extend({
      service: z.string(),
      framework: FrameworkSchema,
      version: z.string(),
      layers: LayerTimesSchema,
    }),
  ),
})
export type Overview = z.infer<typeof OverviewSchema>

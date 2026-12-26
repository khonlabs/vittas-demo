import { z } from 'zod'
import { StatsSchema } from './common'
import { DeploySchema } from './deploy'
import { TimelineQuerySchema } from './request'

/** What requests can be compared by. Each one is also a filter with the same name. */
export const DimensionSchema = z.enum([
  'service',
  'route',
  'method',
  'code',
  'version',
  'environment',
  'framework',
])
export type Dimension = z.infer<typeof DimensionSchema>

export const ExploreGroupSchema = StatsSchema.extend({
  /** A value of the dimension, such as the name of a service or the ID of a route. Empty when nothing splits the requests. */
  name: z.string(),
  /** Bytes. Null when no answer says how big it was */
  sentBytes: z.number().nullable(),
})
export type ExploreGroup = z.infer<typeof ExploreGroupSchema>

/** What the chart can show of each group */
export const MeasureSchema = z.enum(['count', 'errorRate', 'p50', 'p95', 'p99', 'sentBytes'])
export type Measure = z.infer<typeof MeasureSchema>

export const SplitSchema = DimensionSchema.or(z.literal('none'))
export type Split = z.infer<typeof SplitSchema>

export const ExploreQuerySchema = TimelineQuerySchema.extend({
  measure: MeasureSchema.default('count'),
  by: SplitSchema.default('route'),
})
export type ExploreQuery = z.infer<typeof ExploreQuerySchema>

export const ExploreSchema = z.object({
  /** What was asked for. A page that waits for its next answer still shows the one before. */
  measure: MeasureSchema,
  by: SplitSchema,
  from: z.number(),
  bucketMs: z.number(),
  /** Those with the highest measure, highest first */
  groups: z.array(ExploreGroupSchema),
  /** How many more groups there are */
  hidden: z.number(),
  /** The measure of the first few groups over time. Null for a period without requests. */
  lines: z.array(z.object({ name: z.string(), values: z.array(z.number().nullable()) })),
  deploys: z.array(DeploySchema),
})
export type Explore = z.infer<typeof ExploreSchema>

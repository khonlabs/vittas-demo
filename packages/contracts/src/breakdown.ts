import { z } from 'zod'
import { StatsSchema } from './common'
import { DeploySchema } from './deploy'
import { TimelineQuerySchema } from './request'
import { RouteRefSchema } from './route'

/** What requests can be split by. Each one is also a filter with the same name. */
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

/** What the lines of a breakdown can show */
export const BreakdownMeasureSchema = z.enum(['count', 'errorRate', 'p95', 'sentBytes'])
export type BreakdownMeasure = z.infer<typeof BreakdownMeasureSchema>

export const BreakdownQuerySchema = TimelineQuerySchema.extend({
  measure: BreakdownMeasureSchema.default('count'),
  by: DimensionSchema,
})
export type BreakdownQuery = z.infer<typeof BreakdownQuerySchema>

export const BreakdownGroupSchema = StatsSchema.extend({
  /** A value of the dimension, such as the name of a service or the ID of a route */
  name: z.string(),
  /** Bytes. Null when no answer says how big it was */
  sentBytes: z.number().nullable(),
})
export type BreakdownGroup = z.infer<typeof BreakdownGroupSchema>

/** Requests split by one of their properties, such as the version that answered them */
export const BreakdownSchema = z.object({
  /** What was asked for. A page that waits for its next answer still shows the one before. */
  measure: BreakdownMeasureSchema,
  by: DimensionSchema,
  from: z.number(),
  bucketMs: z.number(),
  /** A bar that ends after this doesn't have all of its numbers */
  completeUntil: z.number(),
  /** Those with the highest measure, highest first */
  groups: z.array(BreakdownGroupSchema),
  /** What the groups are called when they are routes, because then a `name` is an ID */
  routes: z.array(RouteRefSchema),
  /** How many more groups there are */
  hidden: z.number(),
  /** The measure of the first few groups over time. Null for a period without requests. */
  lines: z.array(z.object({ name: z.string(), values: z.array(z.number().nullable()) })),
  deploys: z.array(DeploySchema),
})
export type Breakdown = z.infer<typeof BreakdownSchema>

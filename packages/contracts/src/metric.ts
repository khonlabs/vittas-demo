import { z } from 'zod'
import { ScopeQuerySchema } from './common'
import { DeploySchema } from './deploy'
import { TraceSummarySchema } from './trace'

/**
 * A gauge is a value at a moment, such as memory. An amount is one too, but its parts add up, such as the open connections of each pool.
 * A counter only grows, such as orders created.
 * A histogram counts how many measurements fell in each range of values, such as how long emails took to send.
 */
export const MetricKindSchema = z.enum(['gauge', 'amount', 'counter', 'histogram'])
export type MetricKind = z.infer<typeof MetricKindSchema>

/** One value per period. Null when nothing was measured in that period. */
const ValuesSchema = z.array(z.number().nullable())

/** One metric of one service in one environment. The average memory of two services describes neither of them. */
export const MetricSummarySchema = z.object({
  name: z.string(),
  service: z.string(),
  environment: z.string(),
  description: z.string(),
  /** In UCUM, the way OpenTelemetry writes units, such as `By` */
  unit: z.string(),
  kind: MetricKindSchema,
  /** The average of a gauge or an amount, the total of a counter or the p95 of a histogram, over the whole range */
  value: z.number().nullable(),
  trend: ValuesSchema,
})
export type MetricSummary = z.infer<typeof MetricSummarySchema>

export const MetricListSchema = z.object({
  /** By name */
  metrics: z.array(MetricSummarySchema),
  /** How many more there are, which only happens to an app that puts ids in the names of its metrics */
  hidden: z.number(),
})
export type MetricList = z.infer<typeof MetricListSchema>

export const MetricQuerySchema = ScopeQuerySchema.extend({
  /** One of `MetricDetail.dimensions`, or `none`. Without it, one line per service or else per environment, when there are several. */
  by: z.string().optional(),
})
export type MetricQuery = z.infer<typeof MetricQuerySchema>

export const MetricLineSchema = z.object({
  /** The value that this line groups by, or the percentile of a histogram that is not grouped */
  name: z.string(),
  /** Over the whole range, like `MetricSummary.value` */
  value: z.number().nullable(),
  values: ValuesSchema,
})
export type MetricLine = z.infer<typeof MetricLineSchema>

const AttributesSchema = z.record(z.string(), z.string())

/** One measurement that is part of a metric, and the request or job it was taken in */
export const MetricExampleSchema = z.object({
  ts: z.number(),
  /** What was measured, or how much a counter went up */
  value: z.number(),
  attributes: AttributesSchema,
  /** The step that measured it, when the app says */
  spanId: z.string().nullable(),
  request: TraceSummarySchema,
})
export type MetricExample = z.infer<typeof MetricExampleSchema>

export const MetricDetailSchema = MetricSummarySchema.pick({
  name: true,
  description: true,
  unit: true,
  kind: true,
}).extend({
  from: z.number(),
  bucketMs: z.number(),
  /** A bar that ends after this doesn't have all of its numbers */
  completeUntil: z.number(),
  /** What the lines are split by now, or `none` */
  by: z.string(),
  /** What the lines can be split by: `service`, `environment`, `instance` or `attributes.<name>` */
  dimensions: z.array(z.string()),
  /** The largest first */
  lines: z.array(MetricLineSchema),
  /** How many smaller lines were left out because nobody can tell that many apart */
  hidden: z.number(),
  deploys: z.array(DeploySchema),
  /** The highest of a histogram, or the latest of a counter. Always empty for a gauge and an amount, which are the state of a process and belong to no request. */
  examples: z.array(MetricExampleSchema),
})
export type MetricDetail = z.infer<typeof MetricDetailSchema>

const MeasurementSchema = MetricSummarySchema.pick({
  name: true,
  description: true,
  unit: true,
}).extend({ attributes: AttributesSchema, value: z.number() })

/** What a request measured while it ran, and what the processes that handled it measured about themselves meanwhile */
export const TraceMetricsSchema = z.object({
  /** In the order in which they were measured */
  measured: z.array(
    MeasurementSchema.extend({ service: z.string(), ts: z.number(), spanId: z.string().nullable() }),
  ),
  processes: z.array(
    z.object({
      service: z.string(),
      instance: z.string(),
      readings: z.array(
        // One for each metric, and `attributes` say which part it is when a gauge has several, such as one for each database. It is the highest one.
        // The highest value while the request ran, which is often shorter than the time between two readings. Then it is the one right after.
        MeasurementSchema.extend({
          /** The median of the service in the 24 hours before. Null when it was not measured yet. */
          usual: z.number().nullable(),
        }),
      ),
    }),
  ),
})
export type TraceMetrics = z.infer<typeof TraceMetricsSchema>

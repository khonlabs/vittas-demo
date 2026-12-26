import {
  IssueStatusSchema,
  LogLevelSchema,
  MeasureSchema,
  MonthSchema,
  type Range,
  RangeSchema,
  RequestStatusSchema,
  SplitSchema,
  UsageKindSchema,
} from '@vitthas/contracts'
import { z } from 'zod'

/* What lives in the URL. Values that can't be read are dropped, because people edit and share links and that must not break a page. */

/** The filters every page shares. `service` is 'all' or a service name. */
export type Scope = { project: string; range: Range; service: string }

export const ScopeSearchSchema = z.object({
  project: z.string().optional().catch(undefined),
  /** Only set while the organization has no projects. Otherwise the project tells which one it is. */
  organization: z.string().optional().catch(undefined),
  range: RangeSchema.optional().catch(undefined),
  service: z.string().optional().catch(undefined),
})
export type ScopeSearch = z.infer<typeof ScopeSearchSchema>

export const OverviewSearchSchema = z.object({
  /** The service whose panel is open. Unlike `service`, it filters nothing. */
  open: z.string().optional().catch(undefined),
})

export const RoutesSearchSchema = z.object({
  show: z.literal('healthChecks').optional().catch(undefined),
  q: z.string().optional().catch(undefined),
  sort: z.enum(['count', 'p50', 'p95', 'p99', 'errorRate', 'sentBytes']).optional().catch(undefined),
  order: z.literal('asc').optional().catch(undefined),
})
export type RoutesSearch = z.infer<typeof RoutesSearchSchema>

export const TrafficSearchSchema = RoutesSearchSchema.pick({ sort: true, order: true })

/** The filters of the pages about requests, so a link from one to the other keeps them. */
const RequestFilterSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
  status: RequestStatusSchema.optional().catch(undefined),
  route: z.string().optional().catch(undefined),
  method: z.string().optional().catch(undefined),
  code: z.number().int().optional().catch(undefined),
  version: z.string().optional().catch(undefined),
  environment: z.string().optional().catch(undefined),
  framework: z.string().optional().catch(undefined),
})
export type RequestFilterSearch = z.infer<typeof RequestFilterSearchSchema>

export const ExploreSearchSchema = RequestFilterSearchSchema.extend({
  measure: MeasureSchema.optional().catch(undefined),
  by: SplitSchema.optional().catch(undefined),
})
export type ExploreSearch = z.infer<typeof ExploreSearchSchema>

export const RequestsSearchSchema = RequestFilterSearchSchema.extend({
  sort: z.enum(['time', 'duration']).optional().catch(undefined),
  order: z.literal('asc').optional().catch(undefined),
  page: z.number().int().min(1).optional().catch(undefined),
  /** The area dragged on the chart: a time range and a latency range. */
  from: z.number().optional().catch(undefined),
  to: z.number().optional().catch(undefined),
  min: z.number().optional().catch(undefined),
  max: z.number().optional().catch(undefined),
})
export type RequestsSearch = z.infer<typeof RequestsSearchSchema>

export const LogsSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
  level: LogLevelSchema.optional().catch(undefined),
  page: z.number().int().min(1).optional().catch(undefined),
  /** The period picked on the chart */
  from: z.number().optional().catch(undefined),
  to: z.number().optional().catch(undefined),
})
export type LogsSearch = z.infer<typeof LogsSearchSchema>

export const TraceSearchSchema = z.object({
  /** The span to show first, such as the one that wrote a log */
  step: z.string().optional().catch(undefined),
})

export const MetricsSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
})

export const MetricSearchSchema = z.object({
  /** What to split the metric by. Without it, the server chooses. */
  by: z.string().optional().catch(undefined),
})

/** The issues and errors pages. */
export const StatusSearchSchema = z.object({
  status: IssueStatusSchema.optional().catch(undefined),
})

export const UsageSearchSchema = z.object({
  /** Missing for the current month */
  month: MonthSchema.optional().catch(undefined),
  by: z.literal('project').optional().catch(undefined),
  sort: z
    .enum([...UsageKindSchema.options, 'size'])
    .optional()
    .catch(undefined),
  order: z.literal('asc').optional().catch(undefined),
})
export type UsageSearch = z.infer<typeof UsageSearchSchema>

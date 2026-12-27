import {
  BreakdownMeasureSchema,
  DimensionSchema,
  IssueKindSchema,
  IssueStatusSchema,
  LogLevelSchema,
  MonthSchema,
  type Range,
  RangeSchema,
  RequestStatusSchema,
  UsageKindSchema,
} from '@vittas/contracts'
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

/** What the panel next to a list shows. It filters nothing. On the overview it is a service, otherwise an ID. */
export const PanelSearchSchema = z.object({
  open: z.string().optional().catch(undefined),
})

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

/** The number that a page about requests shows over time. Missing for how many there were. */
export const MeasureSearchSchema = z.object({
  measure: BreakdownMeasureSchema.optional().catch(undefined),
})
export type MeasureSearch = z.infer<typeof MeasureSearchSchema>

const RouteSortSchema = z.enum(['count', 'errorRate', 'p50', 'p95', 'p99', 'sentBytes'])
export type RouteSorting = { sort?: z.infer<typeof RouteSortSchema>; order?: 'asc' }

const RequestSortSchema = z.enum(['time', 'duration'])

/** What the server needs to list requests. */
export const RequestsSearchSchema = RequestFilterSearchSchema.extend({
  sort: RequestSortSchema.optional().catch(undefined),
  order: z.literal('asc').optional().catch(undefined),
  page: z.number().int().min(1).optional().catch(undefined),
  /** The area dragged on the chart: a time range and a latency range. */
  from: z.number().optional().catch(undefined),
  to: z.number().optional().catch(undefined),
  min: z.number().optional().catch(undefined),
  max: z.number().optional().catch(undefined),
})
export type RequestsSearch = z.infer<typeof RequestsSearchSchema>

export const TrafficSearchSchema = RequestsSearchSchema.extend({
  ...MeasureSearchSchema.shape,
  /** What the chart and the list are split by. Missing for one line and a list of routes. */
  by: DimensionSchema.optional().catch(undefined),
  /** Missing for the routes that count, or for what the page is split by. */
  list: z.enum(['requests', 'internal', 'healthChecks']).optional().catch(undefined),
  /** Each list sorts by its own columns, and forgets the order when another one is picked. */
  sort: z
    .enum([...RouteSortSchema.options, ...RequestSortSchema.options])
    .optional()
    .catch(undefined),
})
export type TrafficSearch = z.infer<typeof TrafficSearchSchema>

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

/** For a page whose requests open in a panel. */
export const RequestPanelSearchSchema = PanelSearchSchema.extend(TraceSearchSchema.shape)

export const MetricsSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
})

export const MetricSearchSchema = z.object({
  /** What to split the metric by. Without it, the server chooses. */
  by: z.string().optional().catch(undefined),
})

export const IssuesSearchSchema = z.object({
  /** Missing for the open ones */
  status: IssueStatusSchema.optional().catch(undefined),
  kind: IssueKindSchema.optional().catch(undefined),
  q: z.string().optional().catch(undefined),
})
export type IssuesSearch = z.infer<typeof IssuesSearchSchema>

export const UsageSearchSchema = z.object({
  /** Missing for the current month */
  month: MonthSchema.optional().catch(undefined),
  /** Missing for projects, and for the usage of one project, which only has services */
  by: z.literal('service').optional().catch(undefined),
  sort: z
    .enum([...UsageKindSchema.options, 'size'])
    .optional()
    .catch(undefined),
  order: z.literal('asc').optional().catch(undefined),
})
export type UsageSearch = z.infer<typeof UsageSearchSchema>

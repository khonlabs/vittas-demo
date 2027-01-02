import {
  BreakdownMeasureSchema,
  DimensionSchema,
  IssuesQuerySchema,
  LogFilterSchema,
  LogsQuerySchema,
  MonthSchema,
  type Range,
  RangeSchema,
  RequestFilterSchema,
  RequestsQuerySchema,
  RoutesQuerySchema,
  UsageKindSchema,
} from '@vittas/contracts'
import { z } from 'zod'

/* What lives in the URL. People edit and share links, so a value that the API would refuse is dropped and never breaks a page. */

type InUrl<Fields extends z.ZodRawShape> = {
  [Name in keyof Fields]: z.ZodCatch<z.ZodOptional<Fields[Name]>>
}

const inUrl = <Fields extends z.ZodRawShape>(fields: Fields) =>
  z.object(
    Object.fromEntries(
      Object.entries(fields).map(([name, field]) => [name, z.optional(field).catch(undefined)]),
    ) as InUrl<Fields>,
  )

/** The filters every page shares. `environment` and `service` are 'all' or a name. */
export type Scope = { project: string; environment: string; range: Range; service: string }

/** What a list without a time range is filtered by. */
export type Part = Omit<Scope, 'range'>

export const ScopeSearchSchema = inUrl({
  project: z.string(),
  /** Only set while the organization has no projects. Otherwise the project tells which one it is. */
  organization: z.string(),
  /** Missing while the project has one environment. */
  environment: z.string(),
  range: RangeSchema,
  service: z.string(),
})
export type ScopeSearch = z.infer<typeof ScopeSearchSchema>

/** What the panel next to a list shows. It filters nothing. On the overview it is a service, otherwise an ID. */
export const PanelSearchSchema = inUrl({ open: z.string() })

/** The highest or latest comes first, unless the URL says otherwise. */
const OrderSchema = z.literal('asc')

const RequestFilterSearchSchema = inUrl(RequestFilterSchema.shape)
export type RequestFilterSearch = z.infer<typeof RequestFilterSearchSchema>

/** The number that a page about requests shows over time. Missing for how many there were. */
export const MeasureSearchSchema = inUrl({ measure: BreakdownMeasureSchema })
export type MeasureSearch = z.infer<typeof MeasureSearchSchema>

export const RouteSortSchema = RoutesQuerySchema.shape.sort.unwrap()
export type RouteSorting = { sort?: z.infer<typeof RouteSortSchema>; order?: 'asc' }

const { sort, page, from, to, min, max } = RequestsQuerySchema.shape
const RequestSortSchema = sort.unwrap()

/** What the server needs to list requests. */
export const RequestsSearchSchema = RequestFilterSearchSchema.extend(
  inUrl({ sort: RequestSortSchema, order: OrderSchema, page: page.unwrap(), from, to, min, max }).shape,
)
export type RequestsSearch = z.infer<typeof RequestsSearchSchema>

export const TrafficSearchSchema = RequestsSearchSchema.extend({
  ...MeasureSearchSchema.shape,
  ...inUrl({
    /** What the chart and the list are split by. Missing for one line and a list of routes. */
    by: DimensionSchema,
    /** Missing for the routes that count, or for what the page is split by. */
    list: z.enum(['requests', 'internal', 'healthChecks']),
    /** Each list sorts by its own columns, and forgets the order when another one is picked. */
    sort: z.enum([...RouteSortSchema.options, ...RequestSortSchema.options]),
  }).shape,
})
export type TrafficSearch = z.infer<typeof TrafficSearchSchema>

export const LogsSearchSchema = inUrl({
  ...LogFilterSchema.shape,
  page: LogsQuerySchema.shape.page.unwrap(),
  /** The period picked on the chart */
  from: LogsQuerySchema.shape.from,
  to: LogsQuerySchema.shape.to,
})
export type LogsSearch = z.infer<typeof LogsSearchSchema>

/** The span to show first, such as the one that wrote a log */
export const TraceSearchSchema = inUrl({ step: z.string() })

/** For a page whose requests open in a panel. */
export const RequestPanelSearchSchema = PanelSearchSchema.extend(TraceSearchSchema.shape)

export const MetricsSearchSchema = inUrl({ q: z.string() })

/** What to split the metric by. Without it, the server chooses. */
export const MetricSearchSchema = inUrl({ by: z.string() })

const { view, kind, q } = IssuesQuerySchema.shape
/** What the list of issues is filtered by */
export const IssuesSearchSchema = inUrl({
  /** Missing for the open ones */
  view: view.unwrap(),
  kind: kind.unwrap(),
  q: q.unwrap(),
  page: IssuesQuerySchema.shape.page.unwrap(),
})
export type IssuesSearch = z.infer<typeof IssuesSearchSchema>

export const UsageSearchSchema = inUrl({
  /** Missing for the current month */
  month: MonthSchema,
  /** Missing for projects, and for the usage of one project, which only has services */
  by: z.literal('service'),
  sort: z.enum([...UsageKindSchema.options, 'size']),
  order: OrderSchema,
})
export type UsageSearch = z.infer<typeof UsageSearchSchema>

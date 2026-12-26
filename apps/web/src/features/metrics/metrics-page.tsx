import { useQuery } from '@tanstack/react-query'
import { getRouteApi, Link } from '@tanstack/react-router'
import type { MetricSummary } from '@vitthas/contracts'
import { SparkLine } from '~/components/charts/spark'
import { createAppColumnHelper, DataTable, useAppTable } from '~/components/data-table'
import { PageHeader, Panel, TextLink } from '~/components/page'
import { SearchInput } from '~/components/search-input'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { MetricsIcon } from '~/icons'
import { isRuntimeMetric, metricFormat, metricTitle, runtimeMetricsOf, VALUE_LABELS } from '~/lib/metrics'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'

const pageRoute = getRouteApi('/_app/metrics/')

const column = createAppColumnHelper<MetricSummary>()
const COLUMNS = column.columns([
  column.accessor((metric) => `${metricTitle(metric.name)} ${metric.name} ${metric.service}`, {
    id: 'metric',
    header: 'Metric',
    filterFn: 'includesString',
    meta: { className: 'w-full max-w-0' },
    cell: ({ row: { original: metric } }) => (
      <div className="py-0.5">
        <Link to="/metrics/$metric" params={{ metric: metric.name }} className="row-link block truncate">
          <span className="font-medium">{metricTitle(metric.name)}</span>
        </Link>
        <p className="truncate text-xs text-muted-foreground">
          <span className="md:hidden">{metric.service}</span>
          <span className="max-md:hidden">{metric.description || metric.name}</span>
        </p>
      </div>
    ),
  }),
  column.accessor('service', {
    header: 'Service',
    meta: { className: 'max-md:hidden' },
  }),
  column.display({
    id: 'trend',
    header: 'Trend',
    meta: { className: 'pl-6 max-sm:hidden' },
    cell: ({ row: { original: metric } }) => (
      <SparkLine
        values={metric.trend}
        width={160}
        label={`${metricTitle(metric.name)} of ${metric.service} over time`}
      />
    ),
  }),
  column.accessor('value', {
    header: 'In this period',
    meta: { align: 'right' },
    cell: ({ row: { original: metric } }) => (
      <>
        <span className="font-medium">
          {metric.value === null ? 'No data' : metricFormat(metric)(metric.value)}
        </span>
        <span className="block text-xs text-muted-foreground">{VALUE_LABELS[metric.kind]}</span>
      </>
    ),
  }),
])

/** What the app counts itself comes first, because someone chose to count it. */
const ownFirst = (metrics: MetricSummary[]) => [
  ...metrics.filter((metric) => !isRuntimeMetric(metric)),
  ...runtimeMetricsOf(metrics),
]

/** The table keeps its rows until it gets a new list, so this has to be the same one every time. */
const NO_METRICS: MetricSummary[] = []

export function MetricsPage() {
  const scope = useScope()
  const canEdit = useCanEdit()
  const search = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data, isPlaceholderData } = useQuery({ ...queries.metrics(scope), select: ownFirst })
  const q = search.q?.trim() ?? ''
  const table = useAppTable({
    columns: COLUMNS,
    data: data ?? NO_METRICS,
    getRowId: ({ name, service }) => `${name} ${service}`,
    enableSorting: false,
    state: { columnFilters: [{ id: 'metric', value: q }] },
  })
  if (!data) return <PageSkeleton />

  return (
    <>
      <PageHeader
        title="Metrics"
        note="Numbers that your apps measure about themselves, such as how much memory they hold or how many orders they created."
        actions={
          <SearchInput
            label="Filter metrics"
            placeholder="Filter by name or service"
            className="w-64"
            value={search.q ?? ''}
            onChange={(next) =>
              navigate({ search: (prev) => ({ ...prev, q: next || undefined }), replace: true })
            }
          />
        }
      />
      {table.getRowModel().rows.length > 0 ? (
        <Stale active={isPlaceholderData}>
          <Panel>
            <DataTable table={table} label="Metrics" />
          </Panel>
        </Stale>
      ) : (
        <EmptyState
          picture={MetricsIcon}
          title={q ? 'No metrics match this filter' : 'No metrics in this period'}
          action={!q && canEdit && <TextLink to="/connect">See how to connect an app</TextLink>}
        >
          {!q &&
            'Apps send their first metrics after half a minute, with version 0.5.0 of the SDK or a newer one.'}
        </EmptyState>
      )}
    </>
  )
}

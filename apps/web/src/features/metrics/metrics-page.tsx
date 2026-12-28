import { useQuery } from '@tanstack/react-query'
import { getRouteApi, Link } from '@tanstack/react-router'
import type { MetricSummary } from '@vittas/contracts'
import { Card, CardGrid } from '~/components/card-grid'
import { SparkArea } from '~/components/charts/spark'
import { RowOnEnvironment } from '~/components/on-environment'
import { PageHeader, Section, TextLink } from '~/components/page'
import { SearchInput } from '~/components/search-input'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { MetricsIcon } from '~/icons'
import { count, int } from '~/lib/format'
import { matchesMetric, metricFormat, metricsByService, metricTitle, VALUE_LABELS } from '~/lib/metrics'
import { queries } from '~/lib/queries'
import { finished } from '~/lib/scale'
import { useCanEdit, useScope } from '~/lib/scope'

const pageRoute = getRouteApi('/_app/metrics/')

export function MetricsPage() {
  const scope = useScope()
  const canEdit = useCanEdit()
  const search = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data, isPlaceholderData } = useQuery(queries.metrics(scope))
  if (!data) return <PageSkeleton />

  const q = search.q?.trim() ?? ''
  // Filtered last, so what is left stays in the same order
  const services = metricsByService(data.metrics)
    .map((service) => ({ ...service, metrics: service.metrics.filter((metric) => matchesMetric(metric, q)) }))
    .filter(({ metrics }) => metrics.length > 0)
  return (
    <>
      <PageHeader
        title="Metrics"
        note="Numbers that your apps measure about themselves, such as the memory they use or the orders they created."
        actions={
          <SearchInput
            label="Filter metrics"
            placeholder="Filter by name or service"
            className="w-64 max-sm:w-full"
            value={search.q ?? ''}
            onChange={(next) =>
              navigate({ search: (prev) => ({ ...prev, q: next || undefined }), replace: true })
            }
          />
        }
      />
      {services.length > 0 ? (
        <Stale active={isPlaceholderData} className="space-y-section">
          {services.map(({ service, environment, metrics }) => (
            <Section
              key={`${service} ${environment}`}
              title={
                <>
                  {service}
                  <RowOnEnvironment name={environment} />
                </>
              }
            >
              <CardGrid className="sm:grid-cols-2 lg:grid-cols-3">
                {metrics.map((metric) => (
                  <MetricCard key={metric.name} metric={metric} />
                ))}
              </CardGrid>
            </Section>
          ))}
        </Stale>
      ) : (
        <EmptyState
          picture={MetricsIcon}
          title={q ? 'No metrics match this filter' : 'No metrics in this period'}
          action={!q && canEdit && <TextLink to="/settings/connect">See how to connect an app</TextLink>}
        >
          {!q &&
            'Apps send their first metrics after half a minute, with version 0.5.0 of the SDK or a newer one.'}
        </EmptyState>
      )}
      {data.hidden > 0 && (
        <p className="mt-6 text-xs text-muted-foreground">
          These are the first {int(data.metrics.length)} by name, and the filter only looks in those.{' '}
          {count(data.hidden, 'more is', 'more are')} not shown. An app that puts IDs in the names of its
          metrics creates a new one each time.
        </p>
      )}
    </>
  )
}

function MetricCard({ metric }: { metric: MetricSummary }) {
  const title = metricTitle(metric.name)
  return (
    <Card>
      <div className="flex flex-1 flex-col gap-4 p-4">
        <div>
          <h3 className="leading-tight font-medium wrap-anywhere">
            <Link to="/metrics/$metric" params={{ metric: metric.name }} className="row-link">
              {title}
            </Link>
          </h3>
          <p className="mt-1 text-xs text-pretty text-muted-foreground">{metric.description}</p>
        </div>
        <p className="mt-auto flex flex-wrap items-baseline gap-x-2 tabular-nums">
          <span className="text-2xl leading-tight font-semibold tracking-tight">
            {metric.value === null ? 'No data' : metricFormat(metric)(metric.value)}
          </span>
          <span className="text-xs text-muted-foreground">{VALUE_LABELS[metric.kind]}</span>
        </p>
      </div>
      <SparkArea
        values={metric.kind === 'counter' ? finished(metric.trend) : metric.trend}
        color="var(--line-1)"
        label={`${title} of ${metric.service} over time`}
        className="h-16"
      />
    </Card>
  )
}

import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import type { MetricDetail } from '@vitthas/contracts'
import { Key } from '~/components/charts/key'
import { LineChart } from '~/components/charts/line-chart'
import { List, PageHeader, Panel, Section } from '~/components/page'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { MetricsIcon } from '~/icons'
import { MIN } from '~/lib/duration'
import { count, minutes } from '~/lib/format'
import { dimensionLabel, lineColors, metricFormat, metricTitle, VALUE_LABELS } from '~/lib/metrics'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'

const pageRoute = getRouteApi('/_app/metrics/$metric')

/** Percentiles only fit on the chart when there is nothing else to tell apart. The lines are named after them. */
const showsPercentiles = ({ kind, by }: MetricDetail) => kind === 'histogram' && by === 'none'

export function MetricPage() {
  const scope = useScope()
  const { metric } = pageRoute.useParams()
  const { by } = pageRoute.useSearch()
  const { data, isPlaceholderData } = useQuery(queries.metric(scope, metric, by))
  if (!data) return <PageSkeleton />

  const title = metricTitle(metric)
  return (
    <>
      <PageHeader
        title={<span className="font-mono">{title}</span>}
        note={[data.description, title !== metric && metric].filter(Boolean).join('. ')}
        actions={<SplitBy {...data} />}
      />
      {data.lines.length > 0 ? (
        <Stale active={isPlaceholderData}>
          <Lines metric={data} />
        </Stale>
      ) : (
        <EmptyState picture={MetricsIcon} title="Not measured in this period">
          Try a longer time range, or check that the service is running.
        </EmptyState>
      )}
    </>
  )
}

function SplitBy({ by, dimensions }: Pick<MetricDetail, 'by' | 'dimensions'>) {
  const navigate = pageRoute.useNavigate()
  if (dimensions.length === 0) return null
  return (
    <>
      <span id="split-by" className="text-xs text-muted-foreground">
        Split by
      </span>
      <Select
        value={by}
        onValueChange={(next) =>
          navigate({
            search: (prev) => ({ ...prev, by: next ?? undefined }),
            replace: true,
            resetScroll: false,
          })
        }
      >
        <SelectTrigger aria-labelledby="split-by" className="h-9! min-w-36 bg-card">
          <SelectValue>{dimensionLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end" alignItemWithTrigger={false}>
          {[...dimensions, 'none'].map((dimension) => (
            <SelectItem key={dimension} value={dimension} className="h-9">
              {dimensionLabel(dimension)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  )
}

function Lines({ metric }: { metric: MetricDetail }) {
  const format = metricFormat(metric)
  const colorOf = lineColors(metric.lines.map(({ name }) => name))
  const lines = metric.lines.map((line) => ({
    ...line,
    color: colorOf(line.name),
    name: line.name || (metric.by === 'none' ? '' : 'Not set'),
  }))
  return (
    <>
      <Panel className="p-4">
        <p className="text-xs text-muted-foreground">
          {showsPercentiles(metric) ? 'Percentiles' : `The ${VALUE_LABELS[metric.kind]}`} of every{' '}
          {minutes(metric.bucketMs / MIN).replace(/^1 /, '')}
        </p>
        <LineChart
          lines={lines}
          from={metric.from}
          bucketMs={metric.bucketMs}
          format={format}
          deploys={metric.deploys}
          label={`${metricTitle(metric.name)} over time`}
        />
      </Panel>
      <Section
        className="mt-8"
        title="In this period"
        note={
          metric.hidden > 0 &&
          `These have the highest values. ${count(metric.hidden, 'more is', 'more are')} not shown.`
        }
      >
        <List>
          {lines.map(({ name, color, value }) => (
            <li key={name} className="flex items-center justify-between gap-4 px-4 py-2.5 tabular-nums">
              <Key color={color}>
                <span className="break-all">{name || metricTitle(metric.name)}</span>
              </Key>
              <span className="shrink-0">
                <span className="font-medium">{value === null ? 'No data' : format(value)}</span>{' '}
                {!showsPercentiles(metric) && (
                  <span className="text-xs text-muted-foreground">{VALUE_LABELS[metric.kind]}</span>
                )}
              </span>
            </li>
          ))}
        </List>
      </Section>
    </>
  )
}

import { useQuery } from '@tanstack/react-query'
import { getRouteApi, Link } from '@tanstack/react-router'
import type { MetricDetail } from '@vittas/contracts'
import { cn } from 'cn'
import { RouteName, StatusCode } from '~/components/badges'
import { Key } from '~/components/charts/key'
import { LineChart } from '~/components/charts/line-chart'
import { BackLink, List, PageHeader, Section } from '~/components/page'
import { usePanel, useRowLink } from '~/components/side-panel'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { RequestsInPanel } from '~/features/trace/requests-in-panel'
import { MetricsIcon } from '~/icons'
import { MIN } from '~/lib/duration'
import { count, dateTimeSec, minutes } from '~/lib/format'
import {
  attributesText,
  dimensionLabel,
  lineColors,
  metricFormat,
  metricTitle,
  VALUE_LABELS,
} from '~/lib/metrics'
import { heldWhile, queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'

const pageRoute = getRouteApi('/_app/metrics/$metric')

/** Percentiles only fit on the chart when there is nothing else to tell apart. The lines are named after them. */
const showsPercentiles = ({ kind, by }: MetricDetail) => kind === 'histogram' && by === 'none'

export function MetricPage() {
  const scope = useScope()
  const { metric } = pageRoute.useParams()
  const { by, open } = pageRoute.useSearch()
  const { data, isPlaceholderData } = useQuery({ ...queries.metric(scope, metric, by), ...heldWhile(open) })
  if (!data) return <PageSkeleton />

  const title = metricTitle(metric)
  return (
    <RequestsInPanel>
      <PageHeader
        back={<BackLink to="/metrics">Metrics</BackLink>}
        title={title}
        note={[data.description, title !== metric && metric].filter(Boolean).join('. ')}
        actions={<SplitBy {...data} />}
      />
      {data.lines.length > 0 ? (
        <Stale active={isPlaceholderData}>
          <Lines metric={data} />
          <Examples {...data} />
        </Stale>
      ) : (
        <EmptyState picture={MetricsIcon} title="Not measured in this period">
          Try a longer time range, or check that the service is running.
        </EmptyState>
      )}
    </RequestsInPanel>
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
        <SelectTrigger aria-labelledby="split-by" className="h-9! min-w-36">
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
      <div>
        <p className="text-xs text-muted-foreground">
          {showsPercentiles(metric) ? 'Percentiles' : `The ${VALUE_LABELS[metric.kind]}`} of every{' '}
          {minutes(metric.bucketMs / MIN).replace(/^1 /, '')}
        </p>
        <LineChart
          lines={lines}
          from={metric.from}
          bucketMs={metric.bucketMs}
          completeUntil={metric.completeUntil}
          format={format}
          deploys={metric.deploys}
          label={`${metricTitle(metric.name)} over time`}
        />
      </div>
      <Section
        className="mt-section"
        title="In this period"
        note={
          metric.hidden > 0 &&
          `These have the highest values. ${count(metric.hidden, 'more is', 'more are')} not shown.`
        }
      >
        <List>
          {lines.map(({ name, color, value }) => (
            <li key={name} className="list-row flex items-center justify-between gap-4 tabular-nums">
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

/** Where the numbers come from, one request each, so people get from a high value to the reason for it. */
function Examples({ name, unit, kind, examples }: MetricDetail) {
  const { open } = usePanel()
  const rowLink = useRowLink()
  if (examples.length === 0) return null
  const format = metricFormat({ name, unit })
  return (
    <Section
      className="mt-section"
      title="Requests behind it"
      note={
        kind === 'histogram'
          ? 'Where the highest values were measured. Open one to see what happened in it.'
          : 'The latest ones that were counted. Open one to see what happened in it.'
      }
    >
      <List className={cn(open && 'beside-panel')}>
        {examples.map(({ ts, value, attributes, spanId, request }) => (
          <li key={request.id} className="list-row flex items-center gap-4">
            <span className="w-16 shrink-0">
              <StatusCode request={request} />
            </span>
            <div className="min-w-0 flex-1">
              <Link
                to="/traces/$traceId"
                params={{ traceId: request.id }}
                search={{ step: spanId ?? undefined }}
                className="row-link block truncate"
                {...rowLink(request.id, spanId ?? undefined)}
              >
                <RouteName method={request.method} path={request.path} />
              </Link>
              <p className="text-xs break-words text-muted-foreground xl:truncate">
                {[dateTimeSec(ts), request.service, attributesText(attributes)].filter(Boolean).join(', ')}
              </p>
            </div>
            <span className="shrink-0 font-medium tabular-nums">{format(value)}</span>
          </li>
        ))}
      </List>
    </Section>
  )
}

import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { MetricSummary } from '@vittas/contracts'
import { RUNTIME_METRICS } from '@vittas/semantics'
import { SparkLine } from '~/components/charts/spark'
import { RowOnEnvironment } from '~/components/on-environment'
import { List, Section, TextLink } from '~/components/page'
import { metricFormat, metricTitle } from '~/lib/metrics'
import { queries } from '~/lib/queries'
import type { Scope } from '~/lib/search'
import { useAdvanced } from '~/lib/view'

/** What a slow app runs out of first. The Metrics page has the rest. */
const SHOWN: string[] = [RUNTIME_METRICS.cpu.name, RUNTIME_METRICS.memory.name]

/** Every route gets slow when the process itself is short of something, and no single request can tell. */
export function Processes({ scope }: { scope: Scope }) {
  const advanced = useAdvanced()
  const { data } = useQuery({ ...queries.metrics(scope), throwOnError: false })
  const measured = Map.groupBy(
    data?.metrics.filter(({ name }) => SHOWN.includes(name)) ?? [],
    ({ service, environment }) => `${service} ${environment}`,
  )
  if (measured.size === 0) return null
  return (
    <Section
      className="mt-section"
      title="Processor and memory"
      note="The average of this period, and how it changed."
      actions={advanced && <TextLink to="/metrics">All metrics</TextLink>}
    >
      <List>
        {[...measured].map(([key, metrics]) => (
          <li key={key} className="grid items-center gap-x-8 gap-y-1 px-3 py-1.5 md:grid-cols-3">
            <span className="truncate font-medium">
              {metrics[0]!.service}
              <RowOnEnvironment name={metrics[0]!.environment} />
            </span>
            {SHOWN.map((name) => {
              const metric = metrics.find((found) => found.name === name)
              return metric ? <Measured key={name} metric={metric} /> : <span key={name} />
            })}
          </li>
        ))}
      </List>
    </Section>
  )
}

const Measured = ({ metric }: { metric: MetricSummary }) => (
  <Link
    to="/metrics/$metric"
    params={{ metric: metric.name }}
    search={{ service: metric.service, environment: metric.environment }}
    className="-mx-2 flex items-center gap-4 px-2 py-1.5 outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
  >
    <span className="flex-1 text-xs text-muted-foreground">{metricTitle(metric.name)}</span>
    <SparkLine
      values={metric.trend}
      color="var(--line-1)"
      label={`${metricTitle(metric.name)} of ${metric.service} over time`}
    />
    <span className="w-16 text-right font-medium tabular-nums">
      {metric.value === null ? 'No data' : metricFormat(metric)(metric.value)}
    </span>
  </Link>
)

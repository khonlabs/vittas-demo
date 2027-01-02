import { useQuery } from '@tanstack/react-query'
import { ChartFrame } from '~/components/charts/chart-frame'
import { LineChart } from '~/components/charts/line-chart'
import { Skeleton } from '~/components/ui/skeleton'
import { percent } from '~/lib/format'
import { queries } from '~/lib/queries'
import type { RequestChartProps } from './props'

/** The share of requests that failed. A time without requests has none. */
export function FailureRateChart({ scope, filter, height, selected, onSelect }: RequestChartProps) {
  const { data } = useQuery(queries.timeline(scope, filter))
  return (
    <ChartFrame title="Failure rate" note="The share of requests that failed">
      {data ? (
        <LineChart
          lines={[
            {
              name: '',
              color: 'var(--critical)',
              values: data.buckets.map(({ count, errors }) => (count ? errors / count : null)),
            },
          ]}
          from={data.buckets[0].ts}
          bucketMs={data.bucketMs}
          completeUntil={data.completeUntil}
          deploys={data.deploys}
          format={percent}
          label="Failure rate over time"
          height={height}
          selected={selected}
          onSelect={onSelect}
        />
      ) : (
        <Skeleton className="w-full" style={{ height }} />
      )}
    </ChartFrame>
  )
}

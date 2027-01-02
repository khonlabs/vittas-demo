import { useQuery } from '@tanstack/react-query'
import { ChartFrame } from '~/components/charts/chart-frame'
import { Key } from '~/components/charts/key'
import { LineChart } from '~/components/charts/line-chart'
import { Skeleton } from '~/components/ui/skeleton'
import { ms } from '~/lib/format'
import { queries } from '~/lib/queries'
import { type Speed, speedColor, useSpeedName } from '~/lib/speeds'
import { useAdvanced } from '~/lib/view'
import type { RequestChartProps } from './props'

/** How long requests take, for the usual ones and for the slow ones. */
export function ResponseTimeChart({ scope, filter, height, selected, onSelect }: RequestChartProps) {
  const { data } = useQuery(queries.timeline(scope, filter))
  const nameOf = useSpeedName()
  const speeds: Speed[] = useAdvanced() ? ['p99', 'p95', 'p50'] : ['p95', 'p50']
  return (
    <ChartFrame
      title="Response time"
      note={speeds.map((speed) => (
        <Key key={speed} color={speedColor(speed)}>
          {nameOf(speed)}
        </Key>
      ))}
    >
      {data ? (
        <LineChart
          lines={speeds.map((speed) => ({
            name: nameOf(speed),
            color: speedColor(speed),
            values: data.buckets.map((bucket) => bucket[speed]),
          }))}
          from={data.buckets[0].ts}
          bucketMs={data.bucketMs}
          completeUntil={data.completeUntil}
          deploys={data.deploys}
          format={ms}
          label="Response time over time"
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

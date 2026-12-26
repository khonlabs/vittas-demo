import { useQuery } from '@tanstack/react-query'
import type { RequestFilter } from '@vitthas/contracts'
import { Skeleton } from '~/components/ui/skeleton'
import { ms } from '~/lib/format'
import { queries } from '~/lib/queries'
import type { Scope } from '~/lib/search'
import { type Speed, speedColor, useSpeedName } from '~/lib/speeds'
import { useAdvanced } from '~/lib/view'
import { ChartCard } from './chart-card'
import { Key } from './key'
import { LineChart } from './line-chart'

type ResponseTimeChartProps = { scope: Scope; filter?: RequestFilter; height?: number }

/** How long requests take, for the usual ones and for the slow ones. */
export function ResponseTimeChart({ scope, filter, height = 220 }: ResponseTimeChartProps) {
  const { data } = useQuery(queries.timeline(scope, filter))
  const nameOf = useSpeedName()
  const speeds: Speed[] = useAdvanced() ? ['p99', 'p95', 'p50'] : ['p95', 'p50']
  return (
    <ChartCard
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
          deploys={data.deploys}
          format={ms}
          label="Response time over time"
          height={height}
        />
      ) : (
        <Skeleton className="w-full" style={{ height }} />
      )}
    </ChartCard>
  )
}

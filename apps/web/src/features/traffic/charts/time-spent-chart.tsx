import { useQuery } from '@tanstack/react-query'
import type { TimeSpent } from '@vitthas/contracts'
import { ChartFrame } from '~/components/charts/chart-frame'
import { CountChart } from '~/components/charts/count-chart'
import { Key } from '~/components/charts/key'
import { Skeleton } from '~/components/ui/skeleton'
import { ms } from '~/lib/format'
import { slicesFor, timeIn, totalOf } from '~/lib/layers'
import { queries } from '~/lib/queries'
import { useAdvanced } from '~/lib/view'
import type { RequestChartProps } from './props'

/** Where the time of an average request goes, and when that changed. */
export function TimeSpentChart({ scope, filter, height, selected, onSelect }: RequestChartProps) {
  const { data } = useQuery(queries.timeSpent(scope, filter))
  const buckets = data?.buckets.map(({ ts, layers }) => ({ ts, layers, count: totalOf(layers) }))
  const present = slicesFor(useAdvanced()).filter((slice) =>
    buckets?.some(({ layers }) => timeIn(slice, layers) > 0),
  )
  return (
    <ChartFrame
      title="Where the time goes"
      note={present.map(({ id, label, color }) => (
        <Key key={id} color={color}>
          {label}
        </Key>
      ))}
    >
      {data && buckets ? (
        <CountChart<TimeSpent['buckets'][number]>
          buckets={buckets}
          bucketMs={data.bucketMs}
          label="Average time per request, by where it was spent"
          format={ms}
          parts={present.map((slice) => ({
            label: slice.label,
            color: slice.color,
            of: ({ layers }) => timeIn(slice, layers),
          }))}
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

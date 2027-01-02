import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ChartFrame } from '~/components/charts/chart-frame'
import { CountChart } from '~/components/charts/count-chart'
import { Key } from '~/components/charts/key'
import { Segmented } from '~/components/segmented'
import { Skeleton } from '~/components/ui/skeleton'
import { ms } from '~/lib/format'
import { type LayersAt, slicesFor, timeIn, totalOf } from '~/lib/layers'
import { queries } from '~/lib/queries'
import { useSpeedName } from '~/lib/speeds'
import { useAdvanced } from '~/lib/view'
import type { RequestChartProps } from './props'

const SPEEDS: LayersAt['speed'][] = ['p50', 'p95']

/** Where the time of a typical request goes, and when that changed. The slow ones are a click away, for when only they got slower. */
export function TimeSpentChart({ scope, filter, height, selected, onSelect }: RequestChartProps) {
  const { data } = useQuery(queries.timeSpent(scope, filter))
  const [speed, setSpeed] = useState<LayersAt['speed']>('p50')
  const nameOf = useSpeedName()
  const buckets = data?.buckets.map((bucket) => {
    const times = bucket.layers[speed] ?? {}
    return { ts: bucket.ts, times, count: totalOf(times) }
  })
  const present = slicesFor(useAdvanced()).filter((slice) =>
    buckets?.some(({ times }) => timeIn(slice, times) > 0),
  )
  return (
    <ChartFrame
      title="Where the time goes"
      actions={
        <Segmented
          label="Which requests"
          value={speed}
          onChange={setSpeed}
          options={SPEEDS.map((value) => ({ value, label: nameOf(value) }))}
        />
      }
    >
      {data && buckets ? (
        <CountChart<(typeof buckets)[number]>
          buckets={buckets}
          bucketMs={data.bucketMs}
          completeUntil={data.completeUntil}
          label={`Time per request by where it was spent, ${nameOf(speed)}`}
          format={ms}
          nothing={speed === 'p95' ? 'Too few requests to tell' : 'No requests'}
          parts={present.map((slice) => ({
            label: slice.label,
            color: slice.color,
            of: ({ times }) => timeIn(slice, times),
          }))}
          height={height}
          selected={selected}
          onSelect={onSelect}
        />
      ) : (
        <Skeleton className="w-full" style={{ height }} />
      )}
      {/* Too many for the line of the title, which would push this chart below the one next to it */}
      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {present.map(({ id, label, color }) => (
          <Key key={id} color={color}>
            {label}
          </Key>
        ))}
      </p>
    </ChartFrame>
  )
}

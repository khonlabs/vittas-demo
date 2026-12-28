import { useQuery } from '@tanstack/react-query'
import type { Bucket } from '@vittas/contracts'
import { ChartFrame } from '~/components/charts/chart-frame'
import { CountChart, type Part } from '~/components/charts/count-chart'
import { Key } from '~/components/charts/key'
import { Skeleton } from '~/components/ui/skeleton'
import { queries } from '~/lib/queries'
import type { RequestChartProps } from './props'

const PARTS: Part<Bucket>[] = [
  { label: 'Failed', color: 'var(--critical)', of: ({ errors }) => errors },
  { label: 'Not failed', color: 'var(--ok)', of: ({ count, errors }) => count - errors },
]

/** How many requests came in, and how many of them failed. */
export function RequestCountChart({ scope, filter, height, selected, onSelect }: RequestChartProps) {
  const { data } = useQuery(queries.timeline(scope, filter))
  return (
    <ChartFrame
      title="Requests"
      note={PARTS.map(({ label, color }) => (
        <Key key={label} color={color}>
          {label}
        </Key>
      ))}
    >
      {data ? (
        <CountChart
          {...data}
          label="Requests over time"
          noun="request"
          parts={PARTS}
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

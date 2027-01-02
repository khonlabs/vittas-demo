import { useQuery } from '@tanstack/react-query'
import type { Bucket, Work } from '@vittas/contracts'
import { ChartFrame } from '~/components/charts/chart-frame'
import { CountChart, type Part } from '~/components/charts/count-chart'
import { Key } from '~/components/charts/key'
import { Skeleton } from '~/components/ui/skeleton'
import { queries } from '~/lib/queries'
import { WORK } from '~/lib/work'
import type { RequestChartProps } from './props'

const PARTS: Part<Bucket>[] = [
  { label: 'Failed', color: 'var(--critical)', of: ({ errors }) => errors },
  { label: 'Not failed', color: 'var(--ok)', of: ({ count, errors }) => count - errors },
]

/** How many requests came in or jobs ran, and how many of them failed. */
export function RequestCountChart({
  work,
  scope,
  filter,
  height,
  selected,
  onSelect,
}: RequestChartProps & { work: Work }) {
  const { data } = useQuery(queries.timeline(scope, filter))
  return (
    <ChartFrame
      title={WORK[work].label}
      note={PARTS.map(({ label, color }) => (
        <Key key={label} color={color}>
          {label}
        </Key>
      ))}
    >
      {data ? (
        <CountChart
          {...data}
          label={`${WORK[work].label} over time`}
          noun={WORK[work].noun}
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

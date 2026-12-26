import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { Bucket, RequestFilter } from '@vitthas/contracts'
import { Skeleton } from '~/components/ui/skeleton'
import { queries } from '~/lib/queries'
import { scopeSearch } from '~/lib/scope'
import type { Scope } from '~/lib/search'
import { ChartCard } from './chart-card'
import { CountChart, type Part } from './count-chart'
import { Key } from './key'

const PARTS: Part<Bucket>[] = [
  { label: 'Failed', color: 'var(--critical)', of: ({ errors }) => errors },
  { label: 'OK', color: 'var(--bar)', of: ({ count, errors }) => count - errors },
]

type Period = { from: number; to: number }

type RequestCountChartProps = {
  scope: Scope
  title?: string
  filter?: RequestFilter
  height?: number
  selected?: Period
  /** By default this opens the requests of that period. */
  onSelect?: (period: Period) => void
}

/** How many requests came in, and how many of them failed. */
export function RequestCountChart({
  scope,
  title = 'Requests',
  filter,
  height = 220,
  selected,
  onSelect,
}: RequestCountChartProps) {
  const navigate = useNavigate()
  const { data } = useQuery(queries.timeline(scope, filter))
  const openRequests = (period: Period) =>
    navigate({ to: '/requests', search: { ...period, ...filter, service: scopeSearch(scope).service } })
  return (
    <ChartCard
      title={title}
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
          onSelect={onSelect ?? openRequests}
        />
      ) : (
        <Skeleton className="w-full" style={{ height }} />
      )}
    </ChartCard>
  )
}

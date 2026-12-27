import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { BreakdownMeasure, Timeline, Traffic } from '@vitthas/contracts'
import { SparkArea } from '~/components/charts/spark'
import { MeasureNumber } from '~/components/measure-number'
import { SectionError } from '~/components/states'
import { Skeleton } from '~/components/ui/skeleton'
import { MEASURE_ORDER, MEASURES } from '~/lib/measures'
import { queries } from '~/lib/queries'
import type { Scope } from '~/lib/search'

/** The numbers of the period with their shape over time. Each one opens the Requests page on that number. */
export function Numbers({ scope }: { scope: Scope }) {
  const traffic = useQuery({ ...queries.traffic(scope), throwOnError: false })
  const { data: timeline } = useQuery({ ...queries.timeline(scope), throwOnError: false })
  if (traffic.isError) return <SectionError query={traffic} />
  if (!traffic.data) return <Skeleton className="h-44" />
  return (
    <ul className="grid grid-cols-2 border-y lg:grid-cols-4">
      {MEASURE_ORDER.map((measure) => (
        <li
          key={measure}
          className="flex max-lg:nth-[n+3]:border-t max-lg:even:border-l lg:not-first:border-l"
        >
          <Link
            to="/requests"
            search={{ measure: measure === 'count' ? undefined : measure }}
            className="flex min-w-0 flex-1 flex-col px-3 pt-4 transition-colors outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-4"
          >
            <MeasureNumber measure={measure} traffic={traffic.data} />
            <SparkArea
              values={valuesOf(measure, traffic.data, timeline)}
              label={`${MEASURES[measure].label} over time`}
              color={MEASURES[measure].color}
              className="mt-auto pt-3"
            />
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** The last period has only just begun, and would look like a fall. */
const finished = <T,>(buckets: T[]) => buckets.slice(0, -1)

function valuesOf(measure: BreakdownMeasure, traffic: Traffic, timeline?: Timeline) {
  if (measure === 'sentBytes')
    return finished(traffic.buckets).map(({ transfer }) => transfer.sent + transfer.received)
  const buckets = finished(timeline?.buckets ?? [])
  if (measure === 'p95') return buckets.map(({ p95 }) => p95)
  if (measure === 'errorRate') return buckets.map(({ count, errors }) => (count > 0 ? errors / count : 0))
  return buckets.map(({ count }) => count)
}

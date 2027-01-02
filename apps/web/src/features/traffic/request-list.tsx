import { useQuery } from '@tanstack/react-query'
import type { Work } from '@vittas/contracts'
import { sortingInUrl } from '~/components/data-table'
import { Pagination } from '~/components/pagination'
import { PausedNote, usePanel } from '~/components/side-panel'
import { EmptyState, Stale } from '~/components/states'
import { TraceTable } from '~/components/trace-table'
import { Button } from '~/components/ui/button'
import { Skeleton } from '~/components/ui/skeleton'
import { CloseIcon, NoMatchIcon } from '~/icons'
import { count } from '~/lib/format'
import { heldWhile, queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import type { RequestsSearch, TrafficSearch } from '~/lib/search'
import { WORK } from '~/lib/work'
import { NO_FILTERS } from './filters'
import { describeRegion, NO_REGION, regionOf } from './region'
import { requestsIn, usualOrder } from './request-search'

type RequestListProps = {
  work: Work
  search: TrafficSearch
  onChange: (patch: RequestsSearch) => void
}

/** Every request that matches the filters, or only those in the part of the chart that was picked. */
export function RequestList({ work, search, onChange }: RequestListProps) {
  const requests = requestsIn(search)
  const { data, isPlaceholderData } = useQuery({
    ...queries.requests(useScope(), requests),
    ...heldWhile(usePanel().open),
  })
  if (!data) return <Skeleton className="h-64" />
  const { total, items } = data
  const region = regionOf(search)
  return (
    <>
      {region && (
        <div className="mb-4 flex flex-wrap items-center gap-3 tabular-nums">
          <Button variant="secondary" className="h-8" onClick={() => onChange(NO_REGION)}>
            {describeRegion(region)}
            <CloseIcon />
            <span className="sr-only">Clear the selected area</span>
          </Button>
          <p aria-live="polite" className="text-muted-foreground">
            {count(total, WORK[work].noun)}
          </p>
        </div>
      )}
      {total === 0 ? (
        <EmptyState
          picture={NoMatchIcon}
          title={`No ${work} match these filters`}
          action={
            <Button variant="outline" onClick={() => onChange({ ...NO_REGION, ...NO_FILTERS })}>
              Clear filters
            </Button>
          }
        >
          Try a longer time range or clear the filters. Health checks only show when you open their route.
        </EmptyState>
      ) : (
        <Stale active={isPlaceholderData}>
          <Pagination {...data} shown={items.length} onChange={(page) => onChange({ page })}>
            <TraceTable
              label={WORK[work].label}
              traces={items}
              sorting={sortingInUrl(requests, usualOrder(search), onChange)}
            />
          </Pagination>
        </Stale>
      )}
      <PausedNote />
    </>
  )
}

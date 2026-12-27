import { useQuery } from '@tanstack/react-query'
import type { BreakdownMeasure, RouteStats } from '@vittas/contracts'
import type { ReactNode } from 'react'
import { TextLink } from '~/components/page'
import { Segmented } from '~/components/segmented'
import { EmptyState, Stale } from '~/components/states'
import { Button } from '~/components/ui/button'
import { Skeleton } from '~/components/ui/skeleton'
import { NoMatchIcon, RoutesIcon } from '~/icons'
import { DIMENSIONS } from '~/lib/dimensions'
import { int } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import type { RouteSorting, TrafficSearch } from '~/lib/search'
import { NO_FILTERS } from './filters'
import { GroupTable } from './group-table'
import { RequestList } from './request-list'
import { RouteTable } from './route-table'

type List = NonNullable<TrafficSearch['list']> | 'routes'

/** Routes that would only confuse next to the others have a list of their own. */
const splitRoutes = (routes: RouteStats[]) => ({
  routes: routes.filter(({ healthCheck, internal }) => !healthCheck && !internal),
  internal: routes.filter(({ healthCheck, internal }) => !healthCheck && internal),
  // They are called the most, and would push real routes down
  healthChecks: routes.filter(({ healthCheck }) => healthCheck),
})

type RoutesAndRequestsProps = {
  className?: string
  /** How many requests match the filters */
  total: number
  search: TrafficSearch
  onMeasure: (measure: BreakdownMeasure) => void
  onList: (list: TrafficSearch['list']) => void
  onChange: (patch: TrafficSearch) => void
}

/** What the numbers are made of: the routes, or every single request. */
export function RoutesAndRequests({
  className,
  total,
  search,
  onMeasure,
  onList,
  onChange,
}: RoutesAndRequestsProps) {
  const scope = useScope()
  const { data } = useQuery({ ...queries.routes(scope, search), select: splitRoutes })
  const { by, list = 'routes' } = search
  const options: { value: List; label: ReactNode }[] = [
    {
      value: 'routes',
      label: by ? `By ${DIMENSIONS[by].toLowerCase()}` : <Counted n={data?.routes.length}>Routes</Counted>,
    },
    { value: 'requests', label: <Counted n={total}>All requests</Counted> },
  ]
  if (data?.internal.length || list === 'internal')
    options.push({
      value: 'internal',
      label: <Counted n={data?.internal.length}>Between services</Counted>,
    })
  if (data?.healthChecks.length || list === 'healthChecks')
    options.push({
      value: 'healthChecks',
      label: <Counted n={data?.healthChecks.length}>Health checks</Counted>,
    })
  return (
    <section aria-label="Routes and requests" className={className}>
      <Segmented
        label="List"
        look="tabs"
        className="mb-2"
        value={list}
        onChange={(next) => onList(next === 'routes' ? undefined : next)}
        options={options}
      />
      {list === 'requests' ? (
        <RequestList search={search} onChange={onChange} />
      ) : list === 'routes' && by ? (
        <Groups search={{ ...search, by }} onMeasure={onMeasure} />
      ) : (
        <>
          <About list={list} />
          {data ? (
            <RouteTable
              measure={search.measure ?? 'count'}
              routes={data[list]}
              search={search as RouteSorting}
              onChange={onChange}
              empty={<NothingFound list={list} onClear={() => onChange(NO_FILTERS)} />}
            />
          ) : (
            <Skeleton className="h-64" />
          )}
        </>
      )}
    </section>
  )
}

const Counted = ({ n, children }: { n?: number; children: ReactNode }) => (
  <>
    {children}{' '}
    {n !== undefined && <span className="ml-1 text-xs text-muted-foreground tabular-nums">{int(n)}</span>}
  </>
)

/** Why some routes are not in the first list. */
function About({ list }: { list: List }) {
  const canEdit = useCanEdit()
  if (list === 'internal')
    return (
      <p className="my-4 max-w-[80ch] text-muted-foreground">
        Only your own services call these routes. The numbers above count each request once, where it entered
        the system.
      </p>
    )
  if (list === 'healthChecks')
    return (
      <p className="my-4 max-w-[80ch] text-muted-foreground">
        Requests to these routes are kept, but not counted on other pages or by alerts for all routes.{' '}
        {canEdit && (
          <TextLink to="/settings/project" hash="health-checks">
            Choose which paths are health checks
          </TextLink>
        )}
      </p>
    )
  return null
}

const NothingFound = ({ list, onClear }: { list: List; onClear: () => void }) => (
  <EmptyState
    picture={list === 'routes' ? NoMatchIcon : RoutesIcon}
    title="No requests match"
    action={
      <Button variant="outline" onClick={onClear}>
        Clear filters
      </Button>
    }
  >
    Try a longer time range or clear the filters.
  </EmptyState>
)

type GroupsProps = {
  search: TrafficSearch & Required<Pick<TrafficSearch, 'by'>>
  onMeasure: (measure: BreakdownMeasure) => void
}

function Groups({ search, onMeasure }: GroupsProps) {
  const { by, measure = 'count' } = search
  const { data, isPlaceholderData } = useQuery(queries.breakdown(useScope(), { by, measure, filter: search }))
  if (!data) return <Skeleton className="h-64" />
  return (
    <Stale active={isPlaceholderData}>
      <GroupTable breakdown={data} onMeasure={onMeasure} />
      {data.hidden > 0 && (
        <p className="mt-3 text-xs text-muted-foreground">
          {int(data.hidden)} more are not shown. Add a filter to find them.
        </p>
      )}
    </Stale>
  )
}

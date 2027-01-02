import { useQuery } from '@tanstack/react-query'
import type { BreakdownMeasure, Work } from '@vittas/contracts'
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
import { Counted } from './counted'
import { NO_FILTERS } from './filters'
import { GroupTable } from './group-table'
import { RequestList } from './request-list'
import { routesIn } from './request-search'
import { RouteTable } from './route-table'

type List = NonNullable<TrafficSearch['list']> | 'routes'

/** Few apps have this many. More often, each address that someone opened was sent as a route. */
const TOO_MANY = 1_000

type RoutesAndRequestsProps = {
  className?: string
  /** How many match the filters */
  total: number
  /** What the numbers above are about. The lists show the same. */
  work: Work
  search: TrafficSearch
  onMeasure: (measure: BreakdownMeasure) => void
  onList: (list: TrafficSearch['list']) => void
  onChange: (patch: TrafficSearch) => void
}

/** What the numbers are made of: the routes, or every single request. */
export function RoutesAndRequests({
  className,
  total,
  work,
  search,
  onMeasure,
  onList,
  onChange,
}: RoutesAndRequestsProps) {
  const scope = useScope()
  const { data, isPlaceholderData } = useQuery(queries.routes(scope, routesIn(search)))
  const { by, list = 'routes' } = search
  const options: { value: List; label: ReactNode }[] = [
    {
      value: 'routes',
      label: by ? (
        `By ${DIMENSIONS[by].toLowerCase()}`
      ) : (
        <Counted n={data?.counts.routes}>{work === 'jobs' ? 'By name' : 'Routes'}</Counted>
      ),
    },
    { value: 'requests', label: <Counted n={total}>All {work}</Counted> },
  ]
  if (data?.counts.internal || list === 'internal')
    options.push({
      value: 'internal',
      label: <Counted n={data?.counts.internal}>Between services</Counted>,
    })
  if (data?.counts.healthChecks || list === 'healthChecks')
    options.push({
      value: 'healthChecks',
      label: <Counted n={data?.counts.healthChecks}>Health checks</Counted>,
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
        <RequestList work={work} search={search} onChange={onChange} />
      ) : list === 'routes' && by ? (
        <Groups search={{ ...search, by }} onMeasure={onMeasure} />
      ) : (
        <>
          <About list={list} />
          {data ? (
            <Stale active={isPlaceholderData}>
              {data.counts[list] > TOO_MANY && <WhySoMany />}
              <RouteTable
                measure={search.measure ?? 'count'}
                routes={data.routes}
                search={search as RouteSorting}
                onChange={onChange}
                empty={<NothingFound list={list} onClear={() => onChange(NO_FILTERS)} />}
              />
              {data.counts[list] > data.routes.length && (
                <p className="mt-3 text-xs text-muted-foreground">
                  These are the first {int(data.routes.length)} of {int(data.counts[list])}. Search for a path
                  to find the others, or sort by another column.
                </p>
              )}
            </Stale>
          ) : (
            <Skeleton className="h-64" />
          )}
        </>
      )}
    </section>
  )
}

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

/** Nobody can tell from a long list of addresses what is wrong with it, or that it can be changed. */
const WhySoMany = () => (
  <p className="my-4 max-w-[80ch] text-muted-foreground">
    An app rarely has this many routes. Most likely it sends the address of each request instead of its route,
    so <code>/shops/anna</code> and <code>/shops/ben</code> count as two. Send <code>/shops/:name</code> as
    the attribute <code>http.route</code>, and they become one. Our SDKs do that by themselves.{' '}
    <TextLink to="/settings/connect">See how to connect an app</TextLink>
  </p>
)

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

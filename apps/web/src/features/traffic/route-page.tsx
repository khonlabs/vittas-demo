import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import type { RouteStats } from '@vittas/contracts'
import { cn } from 'cn'
import { RouteName, ServiceTag } from '~/components/badges'
import { LayerBars, LayerLegend } from '~/components/layers'
import { BackLink, PageHeader, Section, TextLink } from '~/components/page'
import { PausedNote } from '~/components/side-panel'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { TraceTable } from '~/components/trace-table'
import { RequestsInPanel } from '~/features/trace/requests-in-panel'
import { count, ms } from '~/lib/format'
import { speedsOf, totalOf } from '~/lib/layers'
import { heldWhile, queries } from '~/lib/queries'
import { hasStayedOpen } from '~/lib/request-time'
import { useCanEdit, useScope } from '~/lib/scope'
import { MeasureCharts } from './measure-charts'
import { MeasureTabs } from './measure-tabs'

const pageRoute = getRouteApi('/_app/routes/$routeId')

export function RoutePage() {
  const { routeId } = pageRoute.useParams()
  const { measure = 'count', open } = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  // Its calls count wherever they come from
  const scope = { ...useScope(), service: 'all' }
  const filter = { route: routeId }
  const { data, isPlaceholderData } = useQuery({
    ...queries.route(scope, routeId),
    ...heldWhile(open),
  })
  const { data: traffic } = useQuery(queries.traffic(scope, filter))
  if (!data || !traffic) return <PageSkeleton />
  const { route, slowest, failed } = data
  const requests = { ...filter, list: 'requests', service: undefined } as const
  return (
    <RequestsInPanel>
      <Stale active={isPlaceholderData}>
        <PageHeader
          back={<BackLink to="/requests">Requests</BackLink>}
          title={
            <RouteName method={route.method} path={route.path} className="text-[1em] whitespace-normal" />
          }
          note={
            <>
              <ServiceTag service={route.service} />
              {route.healthCheck && <HealthCheckNote />}
              {route.streams && <StreamsNote {...route.streams} />}
            </>
          }
        />
        <MeasureTabs
          traffic={traffic}
          value={measure}
          onChange={(next) =>
            navigate({
              search: (prev) => ({ ...prev, measure: next === 'count' ? undefined : next }),
              replace: true,
              resetScroll: false,
            })
          }
        />
        <div className="mt-6">
          <MeasureCharts
            scope={scope}
            filter={filter}
            measure={measure}
            traffic={traffic}
            onSelect={(region) => navigate({ to: '/requests', search: { ...requests, ...region, measure } })}
          />
        </div>
        {totalOf(route.layers.p50) > 0 && (
          <Section
            className="mt-section"
            title="Where the time goes"
            note="Across every service that a request passes through."
          >
            <LayerBars layers={route.layers} className="h-6" />
            <div className="mt-2">
              <LayerLegend of={speedsOf(route.layers).map(({ times }) => times)} />
            </div>
          </Section>
        )}
        <div className={cn('mt-section grid gap-x-10 gap-y-section xl:grid-cols-2', open && 'beside-panel')}>
          <Section
            title="Slowest"
            actions={
              <TextLink to="/requests" search={{ ...requests, sort: 'duration' }}>
                View all
              </TextLink>
            }
          >
            <TraceTable label="Slowest requests" traces={slowest} hideRoute />
          </Section>
          <Section
            title="Latest failures"
            actions={
              failed.length > 0 && (
                <TextLink to="/requests" search={{ ...requests, status: 'error' }}>
                  View all
                </TextLink>
              )
            }
          >
            {failed.length ? (
              <TraceTable label="Latest failures" traces={failed} hideRoute />
            ) : (
              <EmptyState picture="ok" title="No failed requests in this period" />
            )}
          </Section>
        </div>
        <PausedNote />
      </Stale>
    </RequestsInPanel>
  )
}

/** Otherwise nobody could tell why connections that are open for hours have a response time of a few milliseconds. */
const StreamsNote = ({ count: answers, p50, longest }: NonNullable<RouteStats['streams']>) =>
  hasStayedOpen(longest) && (
    <p className="mt-1">
      {count(answers, 'answer')} stayed open as a stream, usually for {ms(p50)} and at most for {ms(longest)}.
      Response times are until an answer began.
    </p>
  )

function HealthCheckNote() {
  const canEdit = useCanEdit()
  return (
    <p className="mt-1">
      This is a health check, so its requests are not counted on other pages.{' '}
      {canEdit && (
        <TextLink to="/settings/project" hash="health-checks">
          Change
        </TextLink>
      )}
    </p>
  )
}

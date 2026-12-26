import { useQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { RouteName, ServiceTag } from '~/components/badges'
import { RequestChart } from '~/components/charts/request-chart'
import { RequestCountChart } from '~/components/charts/request-count-chart'
import { ResponseTimeChart } from '~/components/charts/response-time-chart'
import { LayerBar, LayerLegend } from '~/components/layers'
import { PageHeader, Section, TextLink } from '~/components/page'
import { StatRow } from '~/components/stat-row'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { TraceTable } from '~/components/trace-table'
import { ms } from '~/lib/format'
import { totalOf } from '~/lib/layers'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { useAdvanced } from '~/lib/view'

export function RoutePage() {
  const scope = useScope()
  const canEdit = useCanEdit()
  const advanced = useAdvanced()
  const { routeId } = useParams({ from: '/_app/routes/$routeId' })
  const { data, isPlaceholderData } = useQuery(queries.route(scope.project, routeId, scope.range))
  if (!data) return <PageSkeleton />
  const { route, slowest, failed } = data
  const everywhere = { ...scope, service: 'all' }
  const filter = { route: route.id }
  return (
    <Stale active={isPlaceholderData}>
      <PageHeader
        title={<RouteName method={route.method} path={route.path} className="text-xl whitespace-normal" />}
        note={
          <>
            <ServiceTag service={route.service} />
            {route.healthCheck && (
              <p className="mt-1">
                This is a health check, so its requests are not counted on other pages.{' '}
                {canEdit && (
                  <TextLink to="/settings/project" hash="health-checks">
                    Change
                  </TextLink>
                )}
              </p>
            )}
          </>
        }
      />
      <StatRow now={route} />
      <div className="mt-section">
        {advanced ? (
          <RequestChart
            title="Requests to this route"
            scope={everywhere}
            filter={filter}
            focusRoute={route.id}
            height={360}
          />
        ) : (
          <div className="grid gap-6 xl:grid-cols-2">
            <RequestCountChart scope={everywhere} filter={filter} />
            <ResponseTimeChart scope={everywhere} filter={filter} />
          </div>
        )}
      </div>
      <Section
        className="mt-section"
        title="Where the time goes"
        note={`${ms(totalOf(route.layers))} per request on average, across every service it passes through.`}
      >
        <LayerBar layers={route.layers} className="h-6" />
        <div className="mt-2">
          <LayerLegend of={[route.layers]} />
        </div>
      </Section>
      <div className="mt-section grid gap-x-10 gap-y-section xl:grid-cols-2">
        <Section
          title="Slowest"
          actions={
            <TextLink to="/requests" search={{ route: route.id, sort: 'duration', service: undefined }}>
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
              <TextLink to="/requests" search={{ route: route.id, status: 'error', service: undefined }}>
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
    </Stale>
  )
}

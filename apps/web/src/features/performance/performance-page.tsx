import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import type { Overview, RouteStats } from '@vitthas/contracts'
import { ResponseTimeChart } from '~/components/charts/response-time-chart'
import { TimeSpentChart } from '~/components/charts/time-spent-chart'
import { Fact, Facts } from '~/components/facts'
import { PageHeader, Section, TextLink } from '~/components/page'
import { RouteTable } from '~/components/route-table'
import { SearchInput } from '~/components/search-input'
import { Segmented } from '~/components/segmented'
import { Change } from '~/components/stat-row'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { ClockIcon, RoutesIcon, SlowerIcon } from '~/icons'
import { ms } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import type { RoutesSearch } from '~/lib/search'
import type { Speed } from '~/lib/speeds'
import { useAdvanced } from '~/lib/view'
import { Processes } from './processes'

const pageRoute = getRouteApi('/_app/performance')

/** Health checks are called the most and would push real routes down, so they have their own list. */
const splitRoutes = (routes: RouteStats[]) => ({
  routes: routes.filter(({ healthCheck }) => !healthCheck),
  healthChecks: routes.filter(({ healthCheck }) => healthCheck),
})

export function PerformancePage() {
  const scope = useScope()
  const { data: overview, isPlaceholderData } = useQuery(queries.overview(scope))
  if (!overview) return <PageSkeleton />
  return (
    <Stale active={isPlaceholderData}>
      <PageHeader
        title="Performance"
        note="How long your backend takes to answer, and what it spends that time on."
      />
      <Speeds {...overview} />
      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <ResponseTimeChart scope={scope} />
        <TimeSpentChart scope={scope} />
      </div>
      <Processes scope={scope} />
      <Routes />
    </Stale>
  )
}

const LABELS: Record<Speed, { normal: string; advanced: string }> = {
  p50: { normal: 'Typical response time', advanced: 'p50, half finish within' },
  p95: { normal: 'Slowest 5% take more than', advanced: 'p95, 95% finish within' },
  p99: { normal: 'Slowest 1% take more than', advanced: 'p99, 99% finish within' },
}

const Speeds = ({ stats, previous }: Pick<Overview, 'stats' | 'previous'>) => {
  const advanced = useAdvanced()
  return (
    <Facts columns={3}>
      {(['p50', 'p95', 'p99'] as const).map((speed) => (
        <Fact
          key={speed}
          label={LABELS[speed][advanced ? 'advanced' : 'normal']}
          icon={speed === 'p50' ? ClockIcon : SlowerIcon}
        >
          <span className="block text-xl leading-tight font-semibold tabular-nums">{ms(stats[speed])}</span>
          <Change now={stats[speed]} before={previous?.[speed]} upIsBad format={ms} />
        </Fact>
      ))}
    </Facts>
  )
}

function Routes() {
  const scope = useScope()
  const canEdit = useCanEdit()
  const search = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data } = useQuery({ ...queries.routes(scope), select: splitRoutes })
  const show = search.show ?? 'routes'
  const update = (patch: RoutesSearch) =>
    navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true, resetScroll: false })
  if (!data) return null
  return (
    <Section
      id="routes"
      className="mt-section"
      title="Routes"
      note="Named as in your code, not by the values in the URL."
      actions={
        <SearchInput
          label="Filter routes"
          placeholder="Filter by name or service"
          className="w-64"
          value={search.q ?? ''}
          onChange={(next) => update({ q: next || undefined })}
        />
      }
    >
      {(data.healthChecks.length > 0 || show === 'healthChecks') && (
        <Segmented
          label="Show"
          look="tabs"
          className="mb-4"
          value={show}
          onChange={(next) => update({ show: next === 'routes' ? undefined : next })}
          options={[
            { value: 'routes', label: `Routes ${data.routes.length}` },
            { value: 'healthChecks', label: `Health checks ${data.healthChecks.length}` },
          ]}
        />
      )}
      {show === 'healthChecks' && (
        <p className="mb-4 max-w-[80ch] text-muted-foreground">
          Requests to these routes are kept, but not counted on other pages or by alerts for all routes.{' '}
          {canEdit && (
            <TextLink to="/settings/project" hash="health-checks">
              Choose which paths are health checks
            </TextLink>
          )}
        </p>
      )}
      <RouteTable
        about="performance"
        routes={data[show]}
        search={search}
        onChange={update}
        empty={
          <EmptyState
            picture={RoutesIcon}
            title={
              search.q?.trim()
                ? 'No routes match this filter'
                : show === 'healthChecks'
                  ? 'No health checks in this period'
                  : 'No requests in this period'
            }
          />
        }
      />
    </Section>
  )
}

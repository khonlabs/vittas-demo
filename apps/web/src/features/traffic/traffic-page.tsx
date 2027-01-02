import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import type { BreakdownMeasure, Dimension } from '@vittas/contracts'
import { cn } from 'cn'
import { PageHeader } from '~/components/page'
import { PageSkeleton, Stale } from '~/components/states'
import { RequestsInPanel } from '~/features/trace/requests-in-panel'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import type { ScopeSearch, TrafficSearch } from '~/lib/search'
import { BreakdownChart } from './charts/breakdown-chart'
import type { Region } from './charts/request-cloud'
import { Filters } from './filters'
import { CHART_HEIGHT, MeasureCharts } from './measure-charts'
import { MeasureTabs } from './measure-tabs'
import { Processes } from './processes'
import { NO_REGION, regionOf } from './region'
import { RoutesAndRequests } from './routes-and-requests'

const pageRoute = getRouteApi('/_app/requests')

/** The order of a list belongs to that list, and so does the page someone was on. */
const FROM_THE_TOP = { sort: undefined, order: undefined, page: undefined }

/** Every request in the period: how many, how many failed, how long they took and which ones they were. The filters apply to all of it. */
export function TrafficPage() {
  const scope = useScope()
  const search = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data: traffic, isPlaceholderData } = useQuery(queries.traffic(scope, search))
  if (!traffic) return <PageSkeleton />

  const { measure = 'count', by, list } = search
  const update = (patch: TrafficSearch & Pick<ScopeSearch, 'environment'>) =>
    navigate({
      search: (prev) => ({ ...prev, page: undefined, ...patch }),
      replace: true,
      resetScroll: false,
    })
  const showMeasure = (next: BreakdownMeasure) =>
    update({ ...FROM_THE_TOP, measure: next === 'count' ? undefined : next })
  const showRequests = (region: Region) =>
    update({ ...(list !== 'requests' && FROM_THE_TOP), ...NO_REGION, ...region, list: 'requests' })
  const chart = { selected: regionOf(search), onSelect: showRequests }
  return (
    <RequestsInPanel>
      <PageHeader title="Requests" />
      <Filters search={search} counted={traffic} onChange={update} />
      <Stale active={isPlaceholderData}>
        <MeasureTabs traffic={traffic} value={measure} onChange={showMeasure} />
        <div className="mt-6">
          {by ? (
            <Comparison by={by} measure={measure} {...chart} />
          ) : (
            <MeasureCharts scope={scope} filter={search} measure={measure} traffic={traffic} {...chart} />
          )}
        </div>
      </Stale>
      <RoutesAndRequests
        className={cn('mt-section', search.open && 'beside-panel')}
        total={traffic.stats.count}
        work={traffic.work}
        search={search}
        onMeasure={showMeasure}
        onList={(next) => update({ ...FROM_THE_TOP, ...NO_REGION, list: next })}
        onChange={update}
      />
      {measure === 'p95' && <Processes scope={scope} />}
    </RequestsInPanel>
  )
}

type ComparisonProps = {
  by: Dimension
  measure: BreakdownMeasure
  selected?: Region
  onSelect: (region: Region) => void
}

function Comparison({ by, measure, ...chart }: ComparisonProps) {
  const scope = useScope()
  const search = pageRoute.useSearch()
  const { data, isPlaceholderData } = useQuery(queries.breakdown(scope, { by, measure, filter: search }))
  if (!data) return null
  return (
    <Stale active={isPlaceholderData}>
      <BreakdownChart breakdown={data} height={CHART_HEIGHT} {...chart} />
    </Stale>
  )
}

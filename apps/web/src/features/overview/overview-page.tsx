import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import type { Insight, Stats } from '@vitthas/contracts'
import { cn } from 'cn'
import { Fragment, useState } from 'react'
import { RequestChart } from '~/components/charts/request-chart'
import { RequestCountChart } from '~/components/charts/request-count-chart'
import { ResponseTimeChart } from '~/components/charts/response-time-chart'
import { PageHeader, TextLink } from '~/components/page'
import { byImpact, describeChange } from '~/components/route-change'
import { StatRow } from '~/components/stat-row'
import { PageSkeleton, Stale } from '~/components/states'
import { count, dateTime, duringRange, percent } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { useAdvanced } from '~/lib/view'
import { HealthChecksNote } from './health-checks-note'
import { insightKey, InsightList } from './insight-list'
import { NextSteps } from './next-steps'
import { OpenIssues } from './open-issues'
import { ServiceMap } from './service-map'
import { ServicePanel } from './service-panel'

const pageRoute = getRouteApi('/_app/')

export function OverviewPage() {
  const scope = useScope()
  const advanced = useAdvanced()
  const { open } = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data, isPlaceholderData } = useQuery(queries.overview(scope))
  const { data: insights } = useQuery({
    ...queries.insights(scope),
    select: (items) => items.toSorted((a, b) => byImpact(a.route, b.route)),
    throwOnError: false,
  })
  const [picked, setPicked] = useState<string>()
  if (!data) return <PageSkeleton />
  const focused = insights?.find((i) => insightKey(i) === picked) ?? insights?.[0]
  return (
    <Stale active={isPlaceholderData}>
      <Headline insights={insights} stats={data.stats} />
      <StatRow now={data.stats} before={data.previous} />
      <HealthChecksNote {...data.healthChecks} />
      <OpenIssues scope={scope} />
      {advanced ? (
        <div
          className={cn('mt-section', focused && 'grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_21rem]')}
        >
          <RequestChart
            title="Every request in this period"
            scope={scope}
            focusRoute={focused?.route.routeId}
            height={400}
          />
          {insights && focused && (
            <InsightList items={insights} focused={focused} onFocus={(i) => setPicked(insightKey(i))} />
          )}
        </div>
      ) : (
        <div className="mt-section grid gap-6 xl:grid-cols-2">
          <RequestCountChart scope={scope} />
          <ResponseTimeChart scope={scope} />
        </div>
      )}
      <NextSteps />
      <ServiceMap scope={scope} open={open} />
      <ServicePanel
        scope={scope}
        service={open}
        onClose={() =>
          navigate({ search: (prev) => ({ ...prev, open: undefined }), replace: true, resetScroll: false })
        }
      />
    </Stale>
  )
}

const HEADLINE_MAX = 2

const phrase = ({ route }: Insight) => `${route.method} ${route.path} is ${describeChange(route)}`

/** `insights` is missing while the comparison before and after deploys is still unknown. */
type HeadlineProps = { insights?: Insight[]; stats: Stats }

/** One sentence on how the system is doing right now. */
function Headline({ insights, stats }: HeadlineProps) {
  const { project, range, service } = useScope()
  const { data: alerts } = useQuery({ ...queries.firingAlerts(project), throwOnError: false })
  const { data: issues } = useQuery({ ...queries.issues(project, service), throwOnError: false })
  const firing = alerts?.count ?? 0
  const alerting = firing > 0 && <TextLink to="/alerts">{count(firing, 'alert')} firing</TextLink>
  if (!insights?.length) {
    const open = issues?.filter(({ status }) => status === 'open').length
    // Not everything is known yet, so only say what was measured
    const unknown = !insights || open === undefined
    return (
      <PageHeader
        title={
          unknown
            ? 'Overview'
            : open > 0
              ? count(open, 'open issue')
              : firing > 0
                ? `${count(firing, 'alert')} firing`
                : 'No open issues'
        }
        note={
          <>
            {count(stats.count, 'request')} {duringRange(range)}
            {stats.count > 0 && `, ${percent(stats.errorRate)} failed`}. {alerting}
          </>
        }
      />
    )
  }

  const rest = insights.length - HEADLINE_MAX
  const deploys = [...new Map(insights.map((i) => [i.deploy.id, i.deploy])).values()]
  return (
    <PageHeader
      title={
        insights.slice(0, HEADLINE_MAX).map(phrase).join(' and ') +
        (rest > 0 ? `, and ${count(rest, 'more route')} got worse` : '')
      }
      note={
        <>
          Started after deploying{' '}
          {deploys.map((d, i) => (
            <Fragment key={d.id}>
              {i > 0 && ' and '}
              <TextLink to="/deploys/$deployId" params={{ deployId: d.id }}>
                {d.service} {d.version}
              </TextLink>{' '}
              on {dateTime(d.ts)}
            </Fragment>
          ))}{' '}
          {alerting}
        </>
      }
    />
  )
}

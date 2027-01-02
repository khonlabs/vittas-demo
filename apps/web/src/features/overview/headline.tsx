import { useQuery } from '@tanstack/react-query'
import type { ComparedStats, Insight } from '@vittas/contracts'
import { Fragment } from 'react'
import { OnEnvironment } from '~/components/on-environment'
import { PageHeader, TextLink } from '~/components/page'
import { byImpact, describeChange } from '~/components/route-change'
import { count, dateTime, duringRange, percent } from '~/lib/format'
import { totalOf } from '~/lib/issue-lists'
import { queries } from '~/lib/queries'
import type { Scope } from '~/lib/search'
import { describeOutage } from '~/lib/uptime'
import { WORK } from '~/lib/work'

const PHRASES = 2

const phrase = ({ route }: Insight) => `${route.method} ${route.path} is ${describeChange(route)}`

/** One sentence on how the system is doing right now. */
export function Headline({ scope, now: { stats, work } }: { scope: Scope; now: ComparedStats }) {
  const { project, range } = scope
  const { data: insights } = useQuery({
    ...queries.insights(scope),
    select: (items) => items.toSorted((a, b) => byImpact(a.route, b.route)),
    throwOnError: false,
  })
  const { data: alerts } = useQuery({ ...queries.firingAlerts(project), throwOnError: false })
  const { data: issues } = useQuery({ ...queries.issues(scope), throwOnError: false })
  const { data: checks } = useQuery({ ...queries.uptime(project), throwOnError: false })
  const outage = describeOutage(checks ?? [])
  const firing = alerts?.count ?? 0
  const alerting = firing > 0 && <TextLink to="/alerts">{count(firing, 'alert')} firing</TextLink>

  // The app can't say anything worse about itself than that nobody reaches it
  if (outage)
    return (
      <PageHeader
        title={outage}
        note={
          <>
            <TextLink to="/uptime">See when it started</TextLink>. {alerting}
          </>
        }
      />
    )
  if (insights?.length) {
    // The same route can be worse in several environments, or after several deploys
    const routes = [...Map.groupBy(insights, ({ route }) => route.routeId).values()].map(([worst]) => worst!)
    const rest = routes.length - PHRASES
    return (
      <PageHeader
        title={
          routes.slice(0, PHRASES).map(phrase).join(' and ') +
          (rest > 0 ? `, and ${count(rest, 'more route')} got worse` : '')
        }
        note={
          <>
            Started after deploying <Deploys insights={insights} />. {alerting}
          </>
        }
      />
    )
  }
  const open = issues && totalOf(issues.open)
  // Not everything is known yet, so only say what was measured
  const unknown =
    !insights || !alerts || !checks || checks.some(({ status }) => status === 'unknown') || !open
  if (!unknown && open.urgent === 0 && firing === 0 && stats.count === 0)
    return (
      <PageHeader
        title={`No requests ${duringRange(range)}`}
        note="Try a longer time range, or check that your app is running."
      />
    )
  return (
    <PageHeader
      title={
        unknown
          ? 'Overview'
          : // An error that the app handled is no trouble right now
            open.urgent > 0
            ? count(open.count, 'open issue')
            : firing > 0
              ? `${count(firing, 'alert')} firing`
              : 'Everything looks fine'
      }
      note={
        <>
          {count(stats.count, WORK[work].noun)} {duringRange(range)}
          {stats.errorRate !== null && `, ${percent(stats.errorRate)} failed`}. {alerting}
        </>
      }
    />
  )
}

function Deploys({ insights }: { insights: Insight[] }) {
  const deploys = [...new Map(insights.map(({ deploy }) => [deploy.id, deploy])).values()]
  return deploys.map((deploy, i) => (
    <Fragment key={deploy.id}>
      {i > 0 && ' and '}
      <TextLink to="/deploys/$deployId" params={{ deployId: deploy.id }}>
        {deploy.service} {deploy.version}
        <OnEnvironment name={deploy.environment} />
      </TextLink>{' '}
      on {dateTime(deploy.ts)}
    </Fragment>
  ))
}

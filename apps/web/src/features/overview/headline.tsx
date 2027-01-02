import { useQuery } from '@tanstack/react-query'
import type { ComparedStats, Insight, Range, Situation, Unchecked, Work } from '@vittas/contracts'
import { isLive, resume } from '@vittas/core/time-range'
import { Fragment } from 'react'
import { OnEnvironment } from '~/components/on-environment'
import { PageHeader, TextLink } from '~/components/page'
import { RepairAdvice } from '~/components/repair-advice'
import { DAY, MIN } from '~/lib/duration'
import { about, count, dateTime, duringRange, int, lastMinutes, percent, roughly, span } from '~/lib/format'
import { queries } from '~/lib/queries'
import type { Scope } from '~/lib/search'
import { pluralOf, titleOf, worstChanges } from '~/lib/situation'
import { JOB, WORK } from '~/lib/work'

type HeadlineProps = { scope: Scope; shown: ComparedStats }

/** One sentence on how the project is doing right now, and what to do about it. */
export function Headline({ scope, shown }: HeadlineProps) {
  const { data: situation } = useQuery({ ...queries.situation(scope), throwOnError: false })
  if (!isLive(scope.range)) return <PastHeadline range={scope.range} shown={shown} situation={situation} />
  return (
    <PageHeader
      // Without an answer nobody knows, so it only says what was measured
      title={situation ? titleOf(situation) : 'Overview'}
      note={
        <>
          {situation && <Explained situation={situation} />} {numbersOf(shown, duringRange(scope.range))}{' '}
          {situation && situation.kind !== 'alerts' && <Firing project={scope.project} />}
        </>
      }
    />
  )
}

type PastHeadlineProps = { range: Range; shown: ComparedStats; situation?: Situation }

/** How things are now says nothing about a period in the past, so that one speaks for itself. */
const PastHeadline = ({ range, shown, situation }: PastHeadlineProps) => (
  <PageHeader
    title={numbersOf(shown).slice(0, -1)}
    note={
      <>
        This is the time {duringRange(range)}.{' '}
        {situation && (
          <>
            Right now:{' '}
            <TextLink to="/" search={(prev) => ({ ...prev, range: resume(range) })}>
              {titleOf(situation)}
            </TextLink>
            .
          </>
        )}
      </>
    }
  />
)

/** Such as "1,240 requests in the last 6 hours, 3% failed." */
function numbersOf({ stats, work }: ComparedStats, during = '') {
  if (stats.count === 0) return `${['No requests', during].filter(Boolean).join(' ')}.`
  const amount = [count(stats.count, WORK[work].noun), during].filter(Boolean).join(' ')
  return `${amount}, ${percent(stats.errorRate!)} failed.`
}

function Firing({ project }: { project: string }) {
  const { data } = useQuery({ ...queries.firingAlerts(project), throwOnError: false })
  return !!data?.count && <TextLink to="/alerts">{count(data.count, 'alert')} firing</TextLink>
}

/** What the title is made of, and what to do next */
function Explained({ situation }: { situation: Situation }) {
  switch (situation.kind) {
    case 'down':
      return (
        <>
          {situation.addresses.length > 1 ? 'The first one since' : 'Since'}{' '}
          {dateTime(situation.addresses[0]!.since)}.{' '}
          <TextLink to="/uptime">{situation.addresses.length > 1 ? 'See which ones' : 'See why'}</TextLink>.
        </>
      )
    case 'failing':
      return (
        <>
          {int(situation.failures)} of {count(situation.count, WORK[situation.work].noun)} failed{' '}
          {lastMinutes(situation.minutes)}. <FailedLink work={situation.work} />.
        </>
      )
    case 'silent':
      return (
        <>
          {situation.minutes < DAY / MIN ? 'At this time there' : 'There'} are usually{' '}
          {about(situation.usual)} {pluralOf(situation.work)} within {roughly(situation.minutes * MIN)}. Check
          that your app is running and can reach Vittas.
        </>
      )
    case 'regressed':
      return (
        <>
          Started after deploying <Deploys insights={situation.insights} />. Measured{' '}
          {measuredDuring(situation.insights)}.
        </>
      )
    case 'alerts':
      return (
        <>
          <TextLink to="/alerts">See what went above its limit</TextLink>.
        </>
      )
    case 'unsure':
      return (
        <>
          That was {lastMinutes(situation.minutes)}. It can be chance, so Vittas waits for more{' '}
          {pluralOf(situation.work)} before it calls it a problem. <FailedLink work={situation.work} />.
        </>
      )
    case 'unchecked':
      return <VittasFault {...situation} />
    case 'quiet':
      return 'If you expect some, check that your app is running and can reach Vittas.'
    case 'fine':
      return (
        situation.silence &&
        `No ${pluralOf(situation.silence.work)} since ${dateTime(situation.silence.since)}, which is normal at this time.`
      )
    case 'issues':
      return null
  }
}

/** The fault is with Vittas, so this never sends anyone to look for it in their app. */
function VittasFault({ why, since }: Unchecked) {
  switch (why) {
    case 'disk':
      return (
        <>
          Nothing new is stored, so Vittas can't say how your app is doing now.{' '}
          {since !== null && `The last data is from ${dateTime(since)}. `}
          <RepairAdvice broken="disk" />
        </>
      )
    case 'stopped':
      return (
        <>
          Vittas itself has stopped looking for errors, issues and downtime. That says nothing about your app.{' '}
          <RepairAdvice broken="worker" />
        </>
      )
    case 'offline':
      return (
        <>
          Vittas can't get out to the network, so nobody knows whether{' '}
          <TextLink to="/uptime">your addresses</TextLink> answer. Check the network of the machine that it
          runs on.
        </>
      )
    case 'behind':
      return 'Vittas is behind with looking for problems, so there can be one that it does not show yet.'
  }
}

const FailedLink = ({ work }: { work: Work }) => (
  <TextLink to="/requests" search={{ status: 'error', method: work === 'jobs' ? JOB : undefined }}>
    See the failed {pluralOf(work)}
  </TextLink>
)

/** The issue about a route has the numbers of when it began, so this says when the ones in the title are from */
function measuredDuring(insights: Insight[]) {
  const periods = worstChanges(insights).map(({ measured }) => measured)
  return span(Math.min(...periods.map(({ from }) => from)), Math.max(...periods.map(({ to }) => to)))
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

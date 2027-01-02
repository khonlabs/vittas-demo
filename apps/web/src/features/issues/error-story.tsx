import type { ErrorDetail } from '@vittas/contracts'
import { impactNote } from '@vittas/core/impact'
import type { ReactNode } from 'react'
import { Ago } from '~/components/ago'
import { CountChart } from '~/components/charts/count-chart'
import { OnEnvironment } from '~/components/on-environment'
import { Section } from '~/components/page'
import { StackTrace } from '~/components/stack-trace'
import { int } from '~/lib/format'
import { barColor } from '~/lib/issue-kinds'
import { useAdvanced } from '~/lib/view'
import { Grouping } from './grouping'
import { LikelyCause } from './likely-cause'
import { LogsBefore } from './logs-before'
import { Beginning, Fact, Story, StoryHeader } from './story'
import { WhereItHappened } from './where-it-happened'

type ErrorStoryProps = {
  detail: ErrorDetail
  actions?: ReactNode
  /** What AI makes of it. */
  explanation?: ReactNode
  /** Examples to open, for people who can. */
  requests?: ReactNode
}

/** Everything known about one error, in the order in which people ask: since when, because of what, where, and what led to it. */
export function ErrorStory({ detail, actions, explanation, requests }: ErrorStoryProps) {
  const { group, stack, buckets, bucketMs, occurrences, deployBefore } = detail
  const { suspectDeploy: deploy } = group
  const issue = { kind: 'error', status: group.status, impact: group.impact } as const
  const advanced = useAdvanced()
  return (
    <>
      <StoryHeader issue={issue} title={group.type} message={group.message} actions={actions}>
        <p>
          <Beginning issue={group} deploy={deploy ?? deployBefore} /> <Uncaught {...occurrences} />
          {impactNote(group.impact)}
        </p>
      </StoryHeader>
      <Story facts={<Facts detail={detail} />}>
        <CountChart
          buckets={buckets}
          bucketMs={bucketMs}
          deploys={deploy ? [deploy] : []}
          label={`${group.type} count over the last 24 hours`}
          height={180}
          color={barColor(issue)}
        />
        {deploy && <LikelyCause deploy={deploy} stack={stack} />}
        <Section
          title="Where it broke"
          note={`Thrown in ${group.thrownIn}${advanced ? `, in the ${group.layer} layer` : ''}`}
        >
          <div className="border-y">
            <StackTrace frames={stack} filesChanged={deploy?.filesChanged} />
          </div>
        </Section>
        {explanation}
        <LogsBefore {...detail} />
        {requests}
        {advanced && <Grouping {...detail} />}
      </Story>
    </>
  )
}

/** An error that nothing catches is worse than a failed request. How much it ends depends on the language, so this says what is true for all. */
function Uncaught({ count, uncaught }: ErrorDetail['occurrences']) {
  if (uncaught === 0) return null
  return (
    <span className="text-critical-ink">
      Nothing in the app caught it
      {uncaught < count && ` ${int(uncaught)} of the ${int(count)} times in the last 24 hours`}. That ends the
      task, the thread or the whole process that ran into it.
    </span>
  )
}

function Facts({ detail }: { detail: ErrorDetail }) {
  const { group, requests } = detail
  return (
    <>
      <Fact label="in the last 24 hours" big>
        {group.count === 1 ? '1 time' : `${int(group.count)} times`}
      </Fact>
      <Fact label="Failed requests">
        {requests.total > 0
          ? `${int(requests.failed)} of ${int(requests.total)}`
          : group.routeId
            ? 'None'
            : 'No request known'}
      </Fact>
      <Fact label="Last seen">
        <Ago ts={group.lastSeen} />
      </Fact>
      <Fact label="Service">
        {group.service}
        <OnEnvironment name={group.environment} />
      </Fact>
      <WhereItHappened {...detail} />
    </>
  )
}

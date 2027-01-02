import type { Issue, IssueDetail } from '@vittas/contracts'
import type { ReactNode } from 'react'
import { Ago } from '~/components/ago'
import { CodeText } from '~/components/code-text'
import { EvidenceList } from '~/components/evidence-list'
import { OnEnvironment } from '~/components/on-environment'
import { Section, TextLink } from '~/components/page'
import { batchedQuery } from '~/lib/batched-query'
import { dateTime } from '~/lib/format'
import { impactOf } from '~/lib/issue-impact'
import { KINDS } from '~/lib/issue-kinds'
import { useIsShared } from '~/lib/shared-view'
import { LikelyCause } from './likely-cause'
import { Beginning, Fact, Story, StoryHeader } from './story'

type IssueStoryProps = {
  issue: IssueDetail
  actions?: ReactNode
  /** What AI makes of it. */
  explanation?: ReactNode
}

/** Everything known about a slow route, a repeated query and the like: since when, because of what, how it was measured and what to do. */
export function IssueStory({ issue, actions, explanation }: IssueStoryProps) {
  const { title, evidence, recoveredAt, suspectDeploy: deploy, deployBefore } = issue
  // The deploy is already the likely cause
  const measured = evidence.filter(({ type }) => !(deploy && type === 'deployment'))
  return (
    <>
      <StoryHeader issue={issue} title={title} actions={actions}>
        <p>
          <Beginning issue={issue} deploy={deploy ?? deployBefore} />
          {recoveredAt &&
            ` It has been back to normal since ${dateTime(recoveredAt)}, so nobody has to resolve it.`}
        </p>
      </StoryHeader>
      <Story facts={<Facts issue={issue} />}>
        {deploy && <LikelyCause deploy={deploy} />}
        {explanation}
        <Section
          title="Evidence"
          note="Measured when this was last detected. It stays here after the traces expire."
        >
          <EvidenceList evidence={measured} />
        </Section>
        <NextStep issue={issue} />
      </Story>
    </>
  )
}

function Facts({ issue }: { issue: Issue }) {
  const impact = impactOf(issue)
  const shared = useIsShared()
  return (
    <>
      {impact && (
        <Fact label={impact.note} big>
          {impact.value}
        </Fact>
      )}
      <Fact label="Last seen">
        <Ago ts={issue.lastSeen} />
      </Fact>
      <Fact label="Service">
        {issue.service}
        <OnEnvironment name={issue.environment} />
      </Fact>
      {issue.routeId && !shared && (
        <Fact label="Route">
          <TextLink
            to="/routes/$routeId"
            params={{ routeId: issue.routeId }}
            search={{ environment: issue.environment }}
          >
            See all requests to this route
          </TextLink>
        </Fact>
      )}
    </>
  )
}

/** First advice for the cause that was found */
function NextStep({ issue: { kind, evidence } }: { issue: Issue }) {
  const repeated = evidence.find((item) => item.type === 'repeated_query')
  // A route that got slower because of repeated queries is fixed the same way as repeated queries
  const { advice } = KINDS[repeated ? 'repeated_query' : kind]
  if (!advice) return null
  const statement = repeated?.statement ?? ''
  const batched = batchedQuery(statement)
  return (
    <Section title="Where to start">
      <p className="max-w-[80ch] text-pretty">{advice}</p>
      {/* A query that does not look up a single value has no batched form we can guess */}
      {batched !== statement && <CodeText className="mt-3">{batched}</CodeText>}
    </Section>
  )
}

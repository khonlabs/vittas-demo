import { useSuspenseQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import type { ErrorDetail } from '@vitthas/contracts'
import { Ago } from '~/components/ago'
import { ServiceTag } from '~/components/badges'
import { CountChart } from '~/components/charts/count-chart'
import { Fact, Facts } from '~/components/facts'
import { Origin } from '~/components/origin'
import { PageHeader, Panel, Section } from '~/components/page'
import { StackTrace } from '~/components/stack-trace'
import { StatusActions, StatusBadge } from '~/components/status-actions'
import { TraceTable } from '~/components/trace-table'
import { ExplanationSection } from '~/features/explanation/explanation-section'
import { ClockIcon, ErrorIcon, RequestsIcon, WebServiceIcon } from '~/icons'
import { count, int } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { useAdvanced } from '~/lib/view'
import { Grouping } from './grouping'
import { LogsBefore } from './logs-before'
import { Uncaught } from './uncaught'
import { useErrorStatus } from './use-error-status'
import { WhereItHappened } from './where-it-happened'

export function ErrorPage() {
  const { project } = useScope()
  const { fingerprint } = useParams({ from: '/_app/errors/$fingerprint' })
  const { data } = useSuspenseQuery(queries.error(project, fingerprint))
  const { group, issueId, stack, buckets, bucketMs, requests, traces } = data
  const setStatus = useErrorStatus()
  const canEdit = useCanEdit()
  const advanced = useAdvanced()
  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {group.type}
            <StatusBadge status={group.status} />
          </span>
        }
        note={<span className="font-mono text-xs break-words">{group.message}</span>}
        actions={
          canEdit && <StatusActions status={group.status} onChange={(status) => setStatus(group, status)} />
        }
      />
      <Origin issue={group} />
      <Uncaught occurrences={data.occurrences} />
      <ErrorFacts {...data} />
      {issueId && <ExplanationSection issueId={issueId} className="mt-section" />}
      <Section className="mt-section" title="When it happened">
        <Panel className="p-4">
          <CountChart
            buckets={buckets}
            bucketMs={bucketMs}
            deploys={group.suspectDeploy ? [group.suspectDeploy] : []}
            label={`${group.type} count over the last 24 hours`}
          />
        </Panel>
      </Section>
      <WhereItHappened {...data} className="mt-section" />
      <div className="mt-section grid items-start gap-x-10 gap-y-section xl:grid-cols-2">
        <Section
          title="Stack trace"
          note={`Thrown in ${group.thrownIn}${advanced ? `, in the ${group.layer} layer` : ''}`}
        >
          <Panel>
            <StackTrace frames={stack} />
          </Panel>
        </Section>
        <Grouping {...data} />
      </div>
      <LogsBefore {...data} className="mt-section" />
      {traces.length > 0 && (
        <Section
          className="mt-section"
          title="Recent requests with this error"
          note={
            requests.total > 0 &&
            requests.failed === 0 &&
            `None of them failed in the last 24 hours. ${data.occurrences.uncaught > 0 ? 'The app had already answered.' : 'The app handled the error, or it had already answered.'}`
          }
        >
          <TraceTable label="Recent requests with this error" traces={traces} />
        </Section>
      )}
    </>
  )
}

const ErrorFacts = ({ group, requests }: ErrorDetail) => (
  <Facts>
    <Fact label="Last 24 hours" icon={ErrorIcon}>
      {count(group.count, 'time')}
    </Fact>
    <Fact label="Failed requests" icon={RequestsIcon}>
      {requests.total > 0
        ? `${int(requests.failed)} of ${int(requests.total)}`
        : group.routeId
          ? 'None'
          : 'Outside a request'}
    </Fact>
    <Fact label="Last seen" icon={ClockIcon}>
      <Ago ts={group.lastSeen} />
    </Fact>
    <Fact label="Service" icon={WebServiceIcon}>
      <ServiceTag service={group.service} />
    </Fact>
  </Facts>
)

import { useSuspenseQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import type { ErrorGroup } from '@vitthas/contracts'
import { Ago } from '~/components/ago'
import { RouteName, ServiceTag } from '~/components/badges'
import { CountChart } from '~/components/charts/count-chart'
import { Fact, Facts } from '~/components/facts'
import { Origin } from '~/components/origin'
import { PageHeader, Panel, Section, TextLink } from '~/components/page'
import { StackTrace } from '~/components/stack-trace'
import { StatusActions, StatusBadge } from '~/components/status-actions'
import { TraceTable } from '~/components/trace-table'
import { ExplanationSection } from '~/features/explanation/explanation-section'
import { ClockIcon, ErrorIcon, RoutesIcon, WebServiceIcon } from '~/icons'
import { count } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { Grouping } from './grouping'
import { useErrorStatus } from './use-error-status'

export function ErrorPage() {
  const { project } = useScope()
  const { fingerprint } = useParams({ from: '/_app/errors/$fingerprint' })
  const { data } = useSuspenseQuery(queries.error(project, fingerprint))
  const { group, issueId, stack, buckets, bucketMs, traces } = data
  const setStatus = useErrorStatus()
  const canEdit = useCanEdit()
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
      <ErrorFacts group={group} />
      {issueId && <ExplanationSection issueId={issueId} className="mt-10" />}
      <Section className="mt-10" title="When it happened">
        <Panel className="p-4">
          <CountChart
            buckets={buckets}
            bucketMs={bucketMs}
            deploys={group.suspectDeploy ? [group.suspectDeploy] : []}
            label={`${group.type} count over the last 24 hours`}
          />
        </Panel>
      </Section>
      <div className="mt-10 grid items-start gap-x-10 gap-y-12 xl:grid-cols-2">
        <Section title="Stack trace" note={`Thrown in ${group.thrownIn}, in the ${group.layer} layer`}>
          <Panel>
            <StackTrace frames={stack} />
          </Panel>
        </Section>
        <Grouping {...data} />
      </div>
      <Section className="mt-12" title="Recent requests with this error">
        <TraceTable label="Recent requests with this error" traces={traces} />
      </Section>
    </>
  )
}

const ErrorFacts = ({ group }: { group: ErrorGroup }) => (
  <Facts>
    <Fact label="Last 24 hours" icon={ErrorIcon}>
      {count(group.count, 'time')}
    </Fact>
    <Fact label="Last seen" icon={ClockIcon}>
      <Ago ts={group.lastSeen} />
    </Fact>
    <Fact label="Service" icon={WebServiceIcon}>
      <ServiceTag service={group.service} />
    </Fact>
    <Fact label="Route" icon={RoutesIcon}>
      {group.routeId ? (
        <TextLink to="/routes/$routeId" params={{ routeId: group.routeId }}>
          <RouteName method={group.method} path={group.path} />
        </TextLink>
      ) : (
        'Outside a request'
      )}
    </Fact>
  </Facts>
)

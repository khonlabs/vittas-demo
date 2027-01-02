import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { Deploy, Issue } from '@vittas/contracts'
import { cn } from 'cn'
import { Ago } from '~/components/ago'
import { SparkBars } from '~/components/charts/spark'
import { OnEnvironment, RowOnEnvironment } from '~/components/on-environment'
import { List, TextLink } from '~/components/page'
import { useRowLink, useRowsOfPanel } from '~/components/side-panel'
import { StatusToggle } from '~/components/status-actions'
import { useIssueStatus } from '~/hooks/use-issue-status'
import { count, dateTime } from '~/lib/format'
import { causeOf } from '~/lib/issue-cause'
import { impactOf } from '~/lib/issue-impact'
import { barColor, issueColor, KINDS, labelOf } from '~/lib/issue-kinds'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { useAdvanced } from '~/lib/view'

/** Issues, each with what is known about it at a glance. Click a row to read its whole story. */
export const IssueList = ({ issues }: { issues: Issue[] }) => (
  <List className="@container">
    {issues.map((issue) => (
      <li key={issue.id} className="list-row flex items-start gap-3">
        <Row issue={issue} />
      </li>
    ))}
  </List>
)

/** Issues that one deploy started are usually fixed together, so they stay together. Those that did no harm come after all others. */
export const IssueGroups = ({ issues }: { issues: Issue[] }) => {
  const { handled = [], urgent = [] } = Object.groupBy(issues, ({ impact }) =>
    impact === 'handled' ? 'handled' : 'urgent',
  )
  const groups = groupsOf(urgent)
  return (
    <div className="space-y-8">
      {groups.map(({ deploy, issues }) => (
        <section key={deploy?.id ?? 'none'}>
          {(deploy || groups.length > 1) && <GroupHeading deploy={deploy} />}
          <IssueList issues={issues} />
        </section>
      ))}
      {handled.length > 0 && (
        <section>
          <h3 className="mb-2 text-xs text-muted-foreground">
            Handled by the app, so no request failed because of them
          </h3>
          <IssueList issues={handled} />
        </section>
      )}
    </div>
  )
}

type Group = { deploy: Deploy | null; issues: Issue[] }

/** The latest deploy comes first. Issues without a deploy come last. */
const groupsOf = (issues: Issue[]): Group[] =>
  [...Map.groupBy(issues, (issue) => issue.suspectDeploy?.id).values()]
    .map((members) => ({ deploy: members[0]?.suspectDeploy ?? null, issues: members }))
    .sort((a, b) => (b.deploy?.ts ?? 0) - (a.deploy?.ts ?? 0))

const GroupHeading = ({ deploy }: { deploy: Deploy | null }) => (
  <h3 className="mb-2 flex flex-wrap items-baseline gap-x-3 text-xs xl:flex-nowrap">
    {deploy ? (
      <>
        <span className="shrink-0 text-muted-foreground">
          Started with{' '}
          <TextLink to="/deploys/$deployId" params={{ deployId: deploy.id }}>
            {deploy.service} {deploy.version}
            <OnEnvironment name={deploy.environment} />
          </TextLink>
        </span>
        <span className="min-w-0 truncate text-muted-foreground">
          {dateTime(deploy.ts)}
          {deploy.message && `, ${deploy.message}`}
        </span>
      </>
    ) : (
      <span className="text-muted-foreground">Not linked to a deploy</span>
    )}
  </h3>
)

function Row({ issue }: { issue: Issue }) {
  const setStatus = useIssueStatus()
  const canEdit = useCanEdit()
  const cause = causeOf(issue, useAdvanced())
  const { Icon } = KINDS[issue.kind]
  const { impact, trend } = useImpact(issue)
  // Next to a panel the list gets narrower, and no row may move because of it
  const oneLine = useRowsOfPanel() !== null
  return (
    <>
      <Icon className={cn('mt-0.5 size-4 shrink-0', issueColor(issue))} />
      <div className="min-w-0 flex-1">
        <IssueLink
          issue={issue}
          className={cn('line-clamp-3 font-medium break-words', oneLine && 'xl:line-clamp-1')}
        />
        {cause && <p className="truncate text-xs">{cause}</p>}
        {impact && (
          <p className="text-xs text-muted-foreground md:hidden">
            <span className="font-medium text-foreground">{impact.value}</span> {impact.note}
          </p>
        )}
        <p className={cn('text-xs text-muted-foreground', oneLine && 'xl:truncate')}>
          {labelOf(issue)} in {issue.service}
          <RowOnEnvironment name={issue.environment} />, last seen <Ago ts={issue.lastSeen} />
          {issue.reopenedAt && issue.status === 'open' && (
            <span className="font-medium">, came back after it was resolved</span>
          )}
          {issue.recoveredAt && ', back to normal by itself'}
        </p>
      </div>
      {trend && (
        <div className="shrink-0 @max-4xl:hidden">
          <SparkBars values={trend} label="Count per hour over the last 24 hours" color={barColor(issue)} />
        </div>
      )}
      {impact && (
        <div className="w-36 shrink-0 text-right tabular-nums max-md:hidden">
          <p className="font-medium">{impact.value}</p>
          <p className="text-xs text-muted-foreground">{impact.note}</p>
        </div>
      )}
      {canEdit && (
        <StatusToggle
          status={issue.status}
          name={issue.title}
          onChange={(status) => setStatus(issue, status)}
        />
      )}
    </>
  )
}

/** Errors have an address of their own, which is known before the worker makes an issue of them. */
function IssueLink({ issue, className }: { issue: Issue; className?: string }) {
  const rowLink = useRowLink()
  const props = { className: cn('row-link', className), ...rowLink(issue.id) }
  return issue.kind === 'error' ? (
    <Link to="/errors/$fingerprint" params={{ fingerprint: issue.fingerprint }} {...props}>
      {issue.title}
    </Link>
  ) : (
    <Link to="/issues/$issueId" params={{ issueId: issue.id }} {...props}>
      {issue.title}
    </Link>
  )
}

/** How bad an issue is, so people can tell which one to open first. */
function useImpact(issue: Issue) {
  const { data: error } = useQuery({
    ...queries.errors({ ...useScope(), service: 'all' }),
    select: (groups) => groups.find(({ fingerprint }) => fingerprint === issue.fingerprint),
    enabled: issue.kind === 'error',
    throwOnError: false,
  })
  return error
    ? { impact: { value: count(error.count, 'time'), note: 'in 24 hours' }, trend: error.trend }
    : { impact: impactOf(issue) }
}

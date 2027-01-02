import type { Deploy, Issue } from '@vittas/contracts'
import { type Beginning as Since, sinceDeploy, startedAt } from '@vittas/core/beginning'
import { cn } from 'cn'
import type { ReactNode } from 'react'
import { OnEnvironment } from '~/components/on-environment'
import { BackLink, PageTitle, TextLink } from '~/components/page'
import { StatusBadge } from '~/components/status-actions'
import { dateTime } from '~/lib/format'
import { useInPanel } from '~/lib/in-panel'
import { issueColor, KINDS, labelOf } from '~/lib/issue-kinds'

type StoryHeaderProps = {
  issue: Pick<Issue, 'kind' | 'status' | 'impact'>
  title: string
  /** What the error says about itself. */
  message?: string
  /** One or two sentences that sum it all up. */
  children: ReactNode
  actions?: ReactNode
}

/** Says what is wrong before anything else, the same for every kind of issue. */
export function StoryHeader({ issue, title, message, children, actions }: StoryHeaderProps) {
  const { Icon } = KINDS[issue.kind]
  return (
    <header className={useInPanel() ? 'mb-section' : 'mb-10'}>
      <BackLink to="/issues">Issues</BackLink>
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0 flex-1 basis-96">
          <p className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
            <Icon className={cn('size-4', issueColor(issue))} />
            {labelOf(issue)}
            <StatusBadge issue={issue} />
          </p>
          <PageTitle>{title}</PageTitle>
          {message && <p className="mt-2 text-base break-words text-foreground">{message}</p>}
          <div className="mt-3 max-w-[80ch] text-pretty text-muted-foreground">{children}</div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2 sm:shrink-0">{actions}</div>}
      </div>
    </header>
  )
}

/** What happened and why, with the facts next to it. On a small screen and in a panel the facts come after the story. */
export const Story = ({ children, facts }: { children: ReactNode; facts: ReactNode }) => (
  <div className="@container">
    <div className="grid items-start gap-x-16 gap-y-section @6xl:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="min-w-0 space-y-section">{children}</div>
      <aside aria-label="Facts" className="min-w-0 @6xl:border-l @6xl:pl-6">
        <dl className="grid gap-x-8 gap-y-5 @lg:grid-cols-2 @6xl:grid-cols-1">{facts}</dl>
      </aside>
    </div>
  </div>
)

type FactProps = {
  label: string
  /** The one number that says how bad it is. It reads as a sentence: the number, then what it counts. */
  big?: boolean
  children: ReactNode
}

export const Fact = ({ label, big, children }: FactProps) => (
  <div className={cn('flex min-w-0 gap-0.5', big ? 'flex-col-reverse' : 'flex-col')}>
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd
      className={cn(
        'min-w-0 break-words text-foreground tabular-nums',
        big && 'text-2xl leading-tight font-semibold tracking-tight',
      )}
    >
      {children}
    </dd>
  </div>
)

/** When it started or came back, and how long after the last deploy. Whether that deploy has to do with it is another question. */
export function Beginning({ issue, deploy }: { issue: Since; deploy: Deploy | null }) {
  const { firstSeen, reopenedAt, worsenedAt } = issue
  return (
    <>
      {worsenedAt
        ? `First seen on ${dateTime(firstSeen)}. The app handled it until ${dateTime(worsenedAt)}`
        : reopenedAt
          ? `Resolved before, but it came back on ${dateTime(reopenedAt)}`
          : `First seen on ${dateTime(firstSeen)}`}
      {deploy && (
        <>
          , {sinceDeploy(startedAt(issue), deploy)}{' '}
          <TextLink to="/deploys/$deployId" params={{ deployId: deploy.id }}>
            {deploy.service} {deploy.version}
            <OnEnvironment name={deploy.environment} />
          </TextLink>{' '}
          was deployed
        </>
      )}
      .{worsenedAt && ' Since then requests fail because of it.'}
    </>
  )
}

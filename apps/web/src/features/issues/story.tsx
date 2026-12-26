import type { Issue, IssueKind, IssueStatus } from '@vitthas/contracts'
import { cn } from 'cn'
import type { ReactNode } from 'react'
import { BackLink, TextLink } from '~/components/page'
import { StatusBadge } from '~/components/status-actions'
import { dateTime, time } from '~/lib/format'
import { KINDS } from '~/lib/issue-kinds'
import { useIsShared } from '~/lib/shared-view'

type StoryHeaderProps = {
  kind: IssueKind
  status: IssueStatus
  title: string
  /** What the error says about itself. */
  message?: string
  /** One or two sentences that sum it all up. */
  children: ReactNode
  actions?: ReactNode
}

/** Says what is wrong before anything else, the same for every kind of issue. */
export function StoryHeader({ kind, status, title, message, children, actions }: StoryHeaderProps) {
  const { label, Icon } = KINDS[kind]
  return (
    <header className="mb-10">
      {!useIsShared() && <BackLink to="/issues">Issues</BackLink>}
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0 flex-1 basis-96">
          <p className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
            <Icon className={cn('size-4', kind === 'error' && 'text-critical-ink')} />
            {label}
            <StatusBadge status={status} />
          </p>
          <h1
            tabIndex={-1}
            className="text-2xl leading-tight font-semibold tracking-tight break-words outline-none"
          >
            {title}
          </h1>
          {message && <p className="mt-2 text-base break-words text-foreground">{message}</p>}
          <div className="mt-3 max-w-[80ch] text-pretty text-muted-foreground">{children}</div>
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  )
}

/** What happened and why, with the facts next to it. On a small screen the facts come after the story. */
export const Story = ({ children, facts }: { children: ReactNode; facts: ReactNode }) => (
  <div className="grid items-start gap-x-16 gap-y-section xl:grid-cols-[minmax(0,1fr)_17rem]">
    <div className="min-w-0 space-y-section">{children}</div>
    <aside aria-label="Facts" className="min-w-0 xl:border-l xl:pl-6">
      <dl className="grid gap-x-8 gap-y-5 sm:grid-cols-2 xl:grid-cols-1">{facts}</dl>
    </aside>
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

/** When it started or came back, and after which deploy. */
export const Beginning = ({
  issue: { suspectDeploy: deploy, firstSeen, reopenedAt },
}: {
  issue: Pick<Issue, 'suspectDeploy' | 'firstSeen' | 'reopenedAt'>
}) => (
  <>
    {reopenedAt
      ? `Resolved before, but it came back on ${dateTime(reopenedAt)}`
      : `First seen on ${dateTime(firstSeen)}`}
    {deploy && (
      <>
        , after{' '}
        <TextLink to="/deploys/$deployId" params={{ deployId: deploy.id }}>
          {deploy.service} {deploy.version}
        </TextLink>{' '}
        was deployed at {time(deploy.ts)}
      </>
    )}
    .
  </>
)

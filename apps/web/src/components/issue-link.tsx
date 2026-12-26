import { Link } from '@tanstack/react-router'
import type { Issue } from '@vitthas/contracts'
import { cn } from 'cn'
import { KINDS } from '~/lib/issue-kinds'

/** An issue title that makes the whole row clickable. Errors have their own page with the stack trace, so it goes there. */
export function IssueLink({ issue, className }: { issue: Issue; className?: string }) {
  const style = cn('row-link', className)
  return issue.kind === 'error' ? (
    <Link to="/errors/$fingerprint" params={{ fingerprint: issue.fingerprint }} className={style}>
      {issue.title}
    </Link>
  ) : (
    <Link to="/issues/$issueId" params={{ issueId: issue.id }} className={style}>
      {issue.title}
    </Link>
  )
}

/** What kind of issue it is. Red while nobody has dealt with it. */
export function KindIcon({ issue: { kind, status } }: { issue: Issue }) {
  const { Icon } = KINDS[kind]
  return (
    <span
      className={cn(
        'grid size-8 shrink-0 place-items-center',
        status === 'open' ? 'bg-critical-soft text-critical-ink' : 'bg-muted text-muted-foreground',
      )}
    >
      <Icon />
    </span>
  )
}

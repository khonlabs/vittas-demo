import type { Issue, IssueStatus } from '@vittas/contracts'
import { failsRequests } from '@vittas/core/impact'
import type { MouseEvent } from 'react'
import { ToneBadge } from '~/components/badges'
import { Button } from '~/components/ui/button'
import { AgainIcon, CheckIcon, IgnoreIcon } from '~/icons'
import { focusHeading, focusNeighbour } from '~/lib/focus'
import { STATUS_LABEL } from '~/lib/issue-status'
import type { Tone } from '~/lib/tone'

type Known = Pick<Issue, 'kind' | 'status' | 'impact'>

/** An open issue has the color of the harm it does. */
const toneOf = ({ status, ...issue }: Known): Tone => {
  if (status === 'resolved') return 'good'
  if (status === 'ignored' || issue.impact === 'background') return 'neutral'
  return failsRequests(issue) ? 'critical' : 'warn'
}

export const StatusBadge = ({ issue }: { issue: Known }) => (
  <ToneBadge tone={toneOf(issue)}>{STATUS_LABEL[issue.status]}</ToneBadge>
)

type StatusProps = { status: IssueStatus; onChange: (status: IssueStatus) => void }

/** The status buttons on a detail page. */
export function StatusActions({ status, onChange }: StatusProps) {
  const change = (next: IssueStatus) => (event: MouseEvent<HTMLElement>) => {
    // These buttons are about to be replaced
    focusHeading(event.currentTarget)
    onChange(next)
  }
  if (status !== 'open')
    return (
      <Button variant="outline" size="lg" onClick={change('open')}>
        <AgainIcon /> Reopen
      </Button>
    )
  return (
    <>
      <Button variant="outline" size="lg" onClick={change('ignored')}>
        <IgnoreIcon /> Ignore
      </Button>
      <Button size="lg" onClick={change('resolved')}>
        <CheckIcon /> Resolve
      </Button>
    </>
  )
}

/** The button at the end of a list row. `name` is the title that screen reader users hear. */
export function StatusToggle({ status, name, onChange }: StatusProps & { name: string }) {
  const isOpen = status === 'open'
  const change = (event: MouseEvent<HTMLElement>) => {
    focusNeighbour(event.currentTarget)
    onChange(isOpen ? 'resolved' : 'open')
  }
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      // Above the link that covers the row
      className="relative -my-1 shrink-0 text-muted-foreground hover:text-foreground"
      title={isOpen ? 'Resolve' : 'Reopen'}
      aria-label={isOpen ? `Resolve ${name}` : `Reopen ${name}`}
      onClick={change}
    >
      {isOpen ? <CheckIcon /> : <AgainIcon />}
    </Button>
  )
}

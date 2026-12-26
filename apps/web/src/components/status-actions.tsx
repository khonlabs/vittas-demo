import type { IssueStatus } from '@vitthas/contracts'
import type { MouseEvent } from 'react'
import { type Tone, ToneBadge } from '~/components/badges'
import { Button } from '~/components/ui/button'
import { AgainIcon, CheckIcon, IgnoreIcon } from '~/icons'
import { focusHeading, focusNeighbour } from '~/lib/focus'
import { STATUS_LABEL } from '~/lib/issue-status'

const STATUS_TONE: Record<IssueStatus, Tone> = { open: 'critical', resolved: 'good', ignored: 'neutral' }

export const StatusBadge = ({ status }: { status: IssueStatus }) => (
  <ToneBadge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</ToneBadge>
)

type StatusProps = { status: IssueStatus; onChange: (status: IssueStatus) => void }

/** The status buttons on a detail page. */
export function StatusActions({ status, onChange }: StatusProps) {
  const change = (next: IssueStatus) => {
    // These buttons are about to be replaced
    focusHeading()
    onChange(next)
  }
  if (status !== 'open')
    return (
      <Button variant="outline" size="lg" onClick={() => change('open')}>
        <AgainIcon /> Reopen
      </Button>
    )
  return (
    <>
      <Button variant="outline" size="lg" onClick={() => change('ignored')}>
        <IgnoreIcon /> Ignore
      </Button>
      <Button size="lg" onClick={() => change('resolved')}>
        <CheckIcon /> Mark as resolved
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
      title={isOpen ? 'Mark as resolved' : 'Reopen'}
      aria-label={isOpen ? `Resolve ${name}` : `Reopen ${name}`}
      onClick={change}
    >
      {isOpen ? <CheckIcon /> : <AgainIcon />}
    </Button>
  )
}

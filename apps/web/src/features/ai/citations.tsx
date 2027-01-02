import type { AiEvidence } from '@vittas/contracts'
import { Fragment, useState } from 'react'
import { EvidenceItem, metricLabel } from '~/components/evidence-list'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import { count, ms, percent } from '~/lib/format'
import { useAdvanced } from '~/lib/view'

/** A short name that says what the evidence is about without opening it */
function nameOf(item: AiEvidence, advanced: boolean) {
  switch (item.type) {
    case 'metric':
      return item.metric === 'layer_time' ? `${item.label} time` : metricLabel(item, advanced)
    case 'deployment':
      return `deploy ${item.deploy.version}`
    case 'span':
      return 'slow step'
    case 'repeated_query':
      return 'repeated query'
    case 'exception':
      return item.exceptionType
    case 'dependency':
      return item.target
    case 'occurrences':
      return `${count(item.count, 'time')} in ${count(item.hours, 'hour')}`
    case 'logs':
      return 'logs before it'
    case 'request':
      return `${item.trace.method} ${item.trace.path}`
    case 'step':
      return item.label
    case 'request_logs':
      return 'log of the request'
  }
}

/** The measured value. We write it, so it stays right when the text next to it is not. */
function valueOf(item: AiEvidence) {
  switch (item.type) {
    case 'metric': {
      const show = item.unit === 'ms' ? ms : percent
      return `${show(item.before)} to ${show(item.after)}`
    }
    case 'span':
      return ms(item.durationMs)
    case 'repeated_query':
      return count(item.count, 'time')
    case 'dependency':
      return ms(item.typicalMs)
    case 'request':
      return ms(item.trace.duration)
    case 'step':
      return ms(item.durationMs)
    default:
      return null
  }
}

/** The evidence this statement cites. Opens in place, so the reader keeps their position. */
export const Citations = ({ ids, evidence }: { ids: string[]; evidence: AiEvidence[] }) =>
  evidence
    .filter((item) => ids.includes(item.id))
    .map((item) => (
      <Fragment key={item.id}>
        {/* A space instead of a margin, so a label that wraps lines up with the text */}{' '}
        <Citation item={item} />
      </Fragment>
    ))

function Citation({ item }: { item: AiEvidence }) {
  const [open, setOpen] = useState(false)
  const name = nameOf(item, useAdvanced())
  const value = valueOf(item)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`Evidence: ${value === null ? name : `${name}, ${value}`}`}
        className="inline-flex h-6 max-w-full items-center gap-1.5 bg-accent px-2 align-middle text-xs font-normal text-foreground outline-none transition-shadow hover:ring-1 hover:ring-primary focus-visible:ring-2 focus-visible:ring-ring data-popup-open:ring-1 data-popup-open:ring-primary"
      >
        <span className="max-w-56 truncate">{name}</span>
        {value !== null && <span className="shrink-0 text-muted-foreground tabular-nums">{value}</span>}
      </PopoverTrigger>
      <PopoverContent
        aria-label={`Evidence: ${name}`}
        // A link to a step of the same page would leave it open on top of that step
        onClick={({ target }) => (target as Element).closest('a') && setOpen(false)}
      >
        <EvidenceItem item={item} />
      </PopoverContent>
    </Popover>
  )
}

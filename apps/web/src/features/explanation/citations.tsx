import type { ExplanationEvidence } from '@vittas/contracts'
import { Fragment } from 'react'
import { EvidenceItem, metricLabel } from '~/components/evidence-list'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import { count, ms, percent } from '~/lib/format'
import { useAdvanced } from '~/lib/view'

/** A short name that says what the evidence is about without opening it */
function nameOf(item: ExplanationEvidence, advanced: boolean) {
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
  }
}

/** The measured value. We write it, so it stays right when the text next to it is not. */
function valueOf(item: ExplanationEvidence) {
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
    default:
      return null
  }
}

/** The evidence this statement cites. Opens in place, so the reader keeps their position. */
export function Citations({ ids, evidence }: { ids: string[]; evidence: ExplanationEvidence[] }) {
  const advanced = useAdvanced()
  return evidence
    .filter((item) => ids.includes(item.id))
    .map((item) => ({ item, name: nameOf(item, advanced), value: valueOf(item) }))
    .map(({ item, name, value }) => (
      <Fragment key={item.id}>
        {/* A space instead of a margin, so a label that wraps lines up with the text */}{' '}
        <Popover>
          <PopoverTrigger
            aria-label={`Evidence: ${value === null ? name : `${name}, ${value}`}`}
            className="inline-flex h-6 max-w-full items-center gap-1.5 bg-accent px-2 align-middle text-xs font-normal text-foreground outline-none transition-shadow hover:ring-1 hover:ring-primary focus-visible:ring-2 focus-visible:ring-ring data-popup-open:ring-1 data-popup-open:ring-primary"
          >
            <span className="max-w-56 truncate">{name}</span>
            {value !== null && <span className="shrink-0 text-muted-foreground tabular-nums">{value}</span>}
          </PopoverTrigger>
          <PopoverContent aria-label={`Evidence: ${name}`}>
            <EvidenceItem item={item} />
          </PopoverContent>
        </Popover>
      </Fragment>
    ))
}

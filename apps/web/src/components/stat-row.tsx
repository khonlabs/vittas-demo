import type { Stats } from '@vitthas/contracts'
import { cn } from 'cn'
import { Fact, Facts } from '~/components/facts'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ClockIcon,
  type Icon,
  MoreFailuresIcon,
  RequestsIcon,
  SlowerIcon,
} from '~/icons'
import { int, ms, percent } from '~/lib/format'
import { useAdvanced } from '~/lib/view'

type Item = {
  key: Exclude<keyof Stats, 'p99'>
  label: string
  icon: Icon
  format: (n: number) => string
  upIsBad: boolean
}

/** How much, how often it fails, then how fast. */
const NORMAL: Item[] = [
  { key: 'count', label: 'Requests', icon: RequestsIcon, format: int, upIsBad: false },
  { key: 'errorRate', label: 'Failure rate', icon: MoreFailuresIcon, format: percent, upIsBad: true },
  { key: 'p50', label: 'Typical response time', icon: ClockIcon, format: ms, upIsBad: true },
  { key: 'p95', label: 'Slowest 5% take more than', icon: SlowerIcon, format: ms, upIsBad: true },
]

const ADVANCED: Item[] = [
  { key: 'p95', label: 'p95, 95% finish within', icon: SlowerIcon, format: ms, upIsBad: true },
  { key: 'p50', label: 'p50, half finish within', icon: ClockIcon, format: ms, upIsBad: true },
  { key: 'errorRate', label: 'Failure rate', icon: MoreFailuresIcon, format: percent, upIsBad: true },
  { key: 'count', label: 'Requests', icon: RequestsIcon, format: int, upIsBad: false },
]

/** A change under 5% is normal variation. */
const NOTABLE = 0.05

type StatRowProps = {
  now: Stats
  /** The previous period. null means there is nothing to compare with, and missing means don't compare. */
  before?: Stats | null
}

export function StatRow({ now, before }: StatRowProps) {
  const items = useAdvanced() ? ADVANCED : NORMAL
  return (
    <Facts>
      {items.map(({ key, label, icon, format, upIsBad }) => (
        <Fact key={key} label={label} icon={icon}>
          <span className="block text-xl leading-tight font-semibold tabular-nums">{format(now[key])}</span>
          {before !== undefined && (
            <Change now={now[key]} before={before?.[key]} upIsBad={upIsBad} format={format} />
          )}
        </Fact>
      ))}
    </Facts>
  )
}

type ChangeProps = { now: number; before?: number; upIsBad: boolean; format: (n: number) => string }

/** How this number compares with the period before. */
export function Change({ now, before, upIsBad, format }: ChangeProps) {
  if (before === undefined)
    return (
      <span className="text-xs font-normal text-muted-foreground">No earlier period to compare with</span>
    )
  // A rise from zero has no ratio, but it always counts as an increase
  const delta = before ? (now - before) / before : now > 0 ? 1 : 0
  const notable = Math.abs(delta) > NOTABLE
  const Icon = delta >= 0 ? ArrowUpIcon : ArrowDownIcon
  return (
    <span className="mt-0.5 block text-xs font-normal text-muted-foreground tabular-nums">
      {notable ? (
        <span className={cn('font-medium', upIsBad && (delta > 0 ? 'text-critical-ink' : 'text-good-ink'))}>
          <Icon className="mr-0.5 inline size-3.5 align-[-2px]" />
          {delta > 0 ? 'Up from' : 'Down from'}
        </span>
      ) : (
        'About the same as'
      )}{' '}
      {format(before)} in the previous period
    </span>
  )
}

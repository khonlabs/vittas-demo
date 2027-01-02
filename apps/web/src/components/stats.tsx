import type { Stats as RequestStats, Work } from '@vittas/contracts'
import { cn } from 'cn'
import type { ReactNode } from 'react'
import { ArrowDownIcon, ArrowUpIcon } from '~/icons'
import { int, ms, percent } from '~/lib/format'
import { useSpeedName } from '~/lib/speeds'
import { useAdvanced } from '~/lib/view'
import { WORK } from '~/lib/work'

/** The few numbers to read first, side by side. They fit their place, which can be a narrow side panel. */
export const Stats = ({ className, children }: { className?: string; children: ReactNode }) => (
  <div className={cn('@container', className)}>
    <dl className="grid grid-cols-2 gap-x-4 gap-y-6 @3xl:auto-cols-fr @3xl:grid-flow-col @3xl:grid-cols-none">
      {children}
    </dl>
  </div>
)

type StatProps = { label: ReactNode; value: ReactNode; children?: ReactNode }

export const Stat = ({ label, value, children }: StatProps) => (
  <div className="min-w-0 border-l pl-4">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd>
      <span className="mt-1 block text-2xl leading-tight font-semibold tracking-tight break-words tabular-nums">
        {value}
      </span>
      {children && (
        <span className="mt-1 block text-xs text-pretty text-muted-foreground tabular-nums">{children}</span>
      )}
    </dd>
  </div>
)

/** A change under 5% is normal variation. */
const NOTABLE = 0.05

type ChangeProps = {
  now: number
  /** In the period before, equally long. Missing when nobody knows, and then there is nothing to say. */
  before?: number
  /** What a rise means, when it is bad. Going down is then an improvement. */
  upIs?: 'critical' | 'warn'
  format: (n: number) => string
}

const RISE = { critical: 'text-critical-ink', warn: 'text-warn-ink' }

/** How a number compares with the period before. */
export function Change({ now, before, upIs, format }: ChangeProps) {
  if (before === undefined) return null
  // A rise from zero has no ratio, but it always counts as an increase
  const delta = before ? (now - before) / before : now > 0 ? 1 : 0
  if (Math.abs(delta) <= NOTABLE) return 'About the same as before'
  const up = delta > 0
  const Icon = up ? ArrowUpIcon : ArrowDownIcon
  return (
    <>
      <span className={cn('font-medium', upIs && (up ? RISE[upIs] : 'text-good-ink'))}>
        <Icon className="mr-0.5 inline size-3 align-[-1px]" />
        {up ? 'Up' : 'Down'}
      </span>{' '}
      from {format(before)} before
    </>
  )
}

/** How much, how often it fails, then how fast. */
export function RequestStatsRow({ work, now }: { work: Work; now: RequestStats }) {
  const advanced = useAdvanced()
  const nameOf = useSpeedName()
  return (
    <Stats>
      <Stat label={WORK[work].label} value={int(now.count)} />
      <Stat label="Failure rate" value={percent(now.errorRate)} />
      <Stat label={nameOf('p50')} value={ms(now.p50)} />
      <Stat label={nameOf('p95')} value={ms(now.p95)} />
      {advanced && <Stat label={nameOf('p99')} value={ms(now.p99)} />}
    </Stats>
  )
}

import type { Usage, Used } from '@vitthas/contracts'
import { dayName } from '@vitthas/core/month'
import { addUp } from '@vitthas/core/usage'
import type { ReactNode } from 'react'
import { Stat, Stats } from '~/components/stats'
import { bytes, int } from '~/lib/format'
import { isRunning, totalOf } from './totals'

type SummaryProps = {
  usage: Usage
  total: Used
  /** A number that only this page has */
  children?: ReactNode
}

/** The month in a few numbers. They look ahead while it is running, and back once it is over. */
export function Summary({ usage, total, children }: SummaryProps) {
  const running = isRunning(usage)
  return (
    <Stats>
      <Stat label={running ? 'Stored so far' : 'Stored'} value={bytes(total.bytes)} />
      <Stat label="Records" value={int(total.records)} />
      {running ? (
        <Stat
          label="Expected this month"
          value={usage.estimatedBytes === null ? 'Not yet' : bytes(usage.estimatedBytes)}
        >
          {usage.estimatedBytes === null ? 'Needs one full day of data' : 'At the current pace'}
        </Stat>
      ) : (
        <PastDays usage={usage} />
      )}
      {children}
    </Stats>
  )
}

/** Days before anything was counted are not a part of the average. */
function PastDays({ usage: { days, since } }: { usage: Usage }) {
  const counted = days
    .filter(({ day }) => since !== null && day >= since)
    .map(({ day, kinds }) => ({ day, ...totalOf(kinds) }))
  const [largest] = counted.toSorted((a, b) => b.bytes - a.bytes)
  if (!largest) return null
  return (
    <>
      <Stat label="Average per day" value={bytes(addUp(counted).bytes / counted.length)} />
      <Stat label="Largest day" value={bytes(largest.bytes)}>
        {dayName(largest.day)}
      </Stat>
    </>
  )
}

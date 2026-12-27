import type { Usage, UsageLimitState, Used } from '@vitthas/contracts'
import { dayName } from '@vitthas/core/month'
import { addUp } from '@vitthas/core/usage'
import { Stat, Stats } from '~/components/stats'
import { Button } from '~/components/ui/button'
import { bytes, int, percent } from '~/lib/format'
import { LimitSheet } from './limit-sheet'
import { shareOf, totalOf } from './totals'

type SummaryProps = {
  usage: Usage
  total: Used
  /** Missing for members, who can't change it */
  limit?: UsageLimitState
}

/** The month in four numbers. The last two look ahead while it is running, and back once it is over. */
export function Summary({ usage, total, limit }: SummaryProps) {
  const running = usage.month === usage.months.at(-1)!.month
  return (
    <Stats>
      <Stat label={running ? 'Stored so far' : 'Stored'} value={bytes(total.bytes)} />
      <Stat label="Records" value={int(total.records)} />
      {running ? (
        <>
          <Stat
            label="Expected this month"
            value={usage.estimatedBytes === null ? 'Not yet' : bytes(usage.estimatedBytes)}
          >
            {usage.estimatedBytes === null ? 'Needs one full day of data' : 'At the current pace'}
          </Stat>
          <Limit usage={usage} storedBytes={total.bytes} limit={limit} />
        </>
      ) : (
        <PastDays usage={usage} />
      )}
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

function Limit({
  usage: { limitBytes, estimatedBytes },
  storedBytes,
  limit,
}: {
  usage: Usage
  storedBytes: number
  limit?: UsageLimitState
}) {
  return (
    <Stat
      label="Monthly limit"
      value={limitBytes === null ? 'None' : percent(shareOf(storedBytes, limitBytes))}
    >
      {limitBytes === null ? (
        !limit && 'An admin can set one'
      ) : (
        <>
          Used of {bytes(limitBytes)}
          <LimitBar limitBytes={limitBytes} storedBytes={storedBytes} estimatedBytes={estimatedBytes} />
        </>
      )}
      {limit && (
        <LimitSheet
          state={limit}
          trigger={
            <Button variant="outline" size="sm" className="mt-2">
              {limitBytes === null ? 'Set a limit' : 'Edit limit'}
            </Button>
          }
        />
      )}
    </Stat>
  )
}

type LimitBarProps = { limitBytes: number; storedBytes: number; estimatedBytes: number | null }

/** How full the month is. The lighter part is what the days that are left will probably add. */
function LimitBar({ limitBytes, storedBytes, estimatedBytes }: LimitBarProps) {
  const width = (part: number) => `${Math.min(1, shareOf(part, limitBytes)) * 100}%`
  return (
    <span className="relative mt-2 block h-2 bg-accent" aria-hidden>
      <span className="absolute inset-y-0 left-0 bg-axis" style={{ width: width(estimatedBytes ?? 0) }} />
      <span className="absolute inset-y-0 left-0 bg-primary" style={{ width: width(storedBytes) }} />
    </span>
  )
}

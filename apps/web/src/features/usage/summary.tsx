import type { Usage, UsageLimitState, Used } from '@vitthas/contracts'
import { dayName } from '@vitthas/core/month'
import { addUp } from '@vitthas/core/usage'
import type { ReactNode } from 'react'
import { Fact, Facts } from '~/components/facts'
import { Button } from '~/components/ui/button'
import { AlertsIcon, ChartIcon, DatabaseIcon, TableIcon, UsageIcon } from '~/icons'
import { bytes, int, percent } from '~/lib/format'
import { LimitSheet } from './limit-sheet'
import { shareOf, totalOf } from './totals'

type SummaryProps = {
  usage: Usage
  total: Used
  /** Missing for members, who can't change it */
  limit?: UsageLimitState
}

/** The month in four facts. The last two look ahead while it is running, and back once it is over. */
export function Summary({ usage, total, limit }: SummaryProps) {
  const running = usage.month === usage.months.at(-1)!.month
  return (
    <Facts>
      <Fact label={running ? 'Stored so far' : 'Stored'} icon={DatabaseIcon}>
        <Figure value={bytes(total.bytes)} />
      </Fact>
      <Fact label="Records" icon={TableIcon}>
        <Figure value={int(total.records)} />
      </Fact>
      {running ? (
        <>
          <Fact label="Expected by the end of the month" icon={ChartIcon}>
            {usage.estimatedBytes === null ? (
              <Figure value="Not yet" note="Needs one full day of data" />
            ) : (
              <Figure value={bytes(usage.estimatedBytes)} note="At the current pace" />
            )}
          </Fact>
          <Limit usage={usage} storedBytes={total.bytes} limit={limit} />
        </>
      ) : (
        <PastDays usage={usage} />
      )}
    </Facts>
  )
}

const Figure = ({ value, note }: { value: string; note?: ReactNode }) => (
  <>
    <span className="block text-xl leading-tight font-semibold">{value}</span>
    {note && <span className="mt-0.5 block text-xs font-normal text-muted-foreground">{note}</span>}
  </>
)

/** Days before anything was counted are not a part of the average. */
function PastDays({ usage: { days, since } }: { usage: Usage }) {
  const counted = days
    .filter(({ day }) => since !== null && day >= since)
    .map(({ day, kinds }) => ({ day, ...totalOf(kinds) }))
  const [largest] = counted.toSorted((a, b) => b.bytes - a.bytes)
  if (!largest) return null
  return (
    <>
      <Fact label="Average per day" icon={ChartIcon}>
        <Figure value={bytes(addUp(counted).bytes / counted.length)} />
      </Fact>
      <Fact label="Largest day" icon={UsageIcon}>
        <Figure value={bytes(largest.bytes)} note={dayName(largest.day)} />
      </Fact>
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
    <Fact label="Monthly limit" icon={AlertsIcon}>
      {limitBytes === null ? (
        <Figure value="None" note={!limit && 'An admin can set one'} />
      ) : (
        <>
          <Figure value={`${percent(shareOf(storedBytes, limitBytes))} of ${bytes(limitBytes)}`} />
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
    </Fact>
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

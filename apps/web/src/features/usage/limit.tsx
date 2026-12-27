import type { OrganizationUsage, UsageLimitState } from '@vitthas/contracts'
import { Stat } from '~/components/stats'
import { Button } from '~/components/ui/button'
import { bytes, percent } from '~/lib/format'
import { LimitSheet } from './limit-sheet'
import { shareOf } from './totals'

type LimitProps = {
  usage: OrganizationUsage
  storedBytes: number
  /** Missing for members, who can't change it */
  limit?: UsageLimitState
}

/** How much of the monthly limit is used, with the button to change it. */
export function Limit({ usage: { limitBytes, estimatedBytes }, storedBytes, limit }: LimitProps) {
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

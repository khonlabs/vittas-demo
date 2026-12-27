import type { BreakdownMeasure } from '@vitthas/contracts'
import { cn } from 'cn'
import { MEASURES } from '~/lib/measures'

type MeterProps = {
  measure: BreakdownMeasure
  /** The value compared with the highest one in the list, from 0 to 1 */
  share: number
}

/** Shows at a glance how a row compares with the others. The number itself is in its own column. */
export const Meter = ({ measure, share }: MeterProps) => (
  <span
    aria-hidden
    className={cn('block h-2', share > 0 && 'min-w-px')}
    style={{ width: `${share * 100}%`, background: MEASURES[measure].color }}
  />
)

/** Compares every value with the highest one. */
export function shareOfHighest(values: (number | null)[]) {
  const highest = Math.max(0, ...values.map((value) => value ?? 0))
  return (value: number | null) => (highest > 0 ? (value ?? 0) / highest : 0)
}

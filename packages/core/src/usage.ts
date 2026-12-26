import type { UsagePercent, Used } from '@vitthas/contracts'
import { DAY_MS, dayOf, monthOf, monthRange } from './month'

/** What was stored on one day. Lists have the oldest day first, without days that stored nothing. */
export type UsageDay = Used & { day: string }

/** Long enough to have a weekend in it, short enough to follow a change */
const PACE_DAYS = 7

export const addUp = (parts: Used[]): Used =>
  parts.reduce((sum, { records, bytes }) => ({ records: sum.records + records, bytes: sum.bytes + bytes }), {
    records: 0,
    bytes: 0,
  })

export const usageOfMonth = (days: UsageDay[], month: string) =>
  addUp(days.filter(({ day }) => monthOf(day) === month))

/**
 * The size this month ends with when the days that are left are like the last full ones.
 * Null before the first full day. The day the first data arrived is not a full one.
 */
export function estimateMonth(days: UsageDay[], now: number) {
  const first = days[0]?.day
  if (first === undefined) return null
  const lastDays = Array.from({ length: PACE_DAYS }, (_, index) => dayOf(now - (index + 1) * DAY_MS)).filter(
    (day) => day > first,
  )
  if (lastDays.length === 0) return null
  const { bytes } = addUp(days.filter(({ day }) => lastDays.includes(day)))
  const month = monthOf(now)
  const daysLeft = (monthRange(month).to - now) / DAY_MS
  return Math.round(usageOfMonth(days, month).bytes + (bytes / lastDays.length) * daysLeft)
}

/** The highest of these percents of a limit that is reached, or null */
export const reachedPercent = (usedBytes: number, limitBytes: number, percents: UsagePercent[]) =>
  percents
    .filter((percent) => usedBytes * 100 >= limitBytes * percent)
    .toSorted((a, b) => b - a)
    .at(0) ?? null

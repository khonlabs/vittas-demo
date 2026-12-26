import { clockIn } from './format'

/* Usage is counted in days and months of UTC, so everyone in an organization sees the same total. Written as "2026-12-26" and "2026-12". */

export const DAY_MS = 24 * 60 * 60_000

const MONTH_NAME = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' })
const utc = clockIn('UTC')

export const dayOf = (ts: number) => new Date(ts).toISOString().slice(0, 10)

/** The month of a day or of a point in time */
export const monthOf = (at: string | number) => (typeof at === 'string' ? at : dayOf(at)).slice(0, 7)

/** From the start of a month up to the start of the next one, in epoch ms */
export function monthRange(month: string) {
  const [year, number] = month.split('-').map(Number) as [number, number]
  return { from: Date.UTC(year, number - 1), to: Date.UTC(year, number) }
}

export function daysIn(month: string) {
  const { from, to } = monthRange(month)
  return Array.from({ length: (to - from) / DAY_MS }, (_, index) => dayOf(from + index * DAY_MS))
}

/** Every month from the first one to the last one, oldest first */
export function monthsBetween(first: string, last: string) {
  const months = [first]
  while (months.at(-1)! < last) months.push(monthOf(monthRange(months.at(-1)!).to))
  return months
}

/** "26 Dec" */
export const dayName = (day: string) => utc.day(Date.parse(day))

/** "December 2026" */
export const monthName = (month: string) => MONTH_NAME.format(monthRange(month).from)

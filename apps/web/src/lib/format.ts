import type { QuickRange, Range } from '@vittas/contracts'
import { count, int, minutes, ms } from '@vittas/core/format'
import { isLive, windowOf } from '@vittas/core/time-range'
import { DAY, MIN } from './duration'
import { viewerClock } from './time-zone'

export { bytes, count, duration, int, minutes, ms, percent } from '@vittas/core/format'

export const time = (ts: number) => viewerClock().time(ts)
export const day = (ts: number) => viewerClock().day(ts)
export const date = (ts: number) => viewerClock().date(ts)
export const dateTime = (ts: number) => viewerClock().dateTime(ts)
export const dateTimeSec = (ts: number) => viewerClock().dateTimeSec(ts)
export const span = (from: number, to: number) => viewerClock().span(from, to)
/** The time of a bar, and whether something in it is still missing. */
export const barTime = (from: number, to: number, completeUntil: number) =>
  to > completeUntil ? `${span(from, to)}, not complete` : span(from, to)

/** What people see as the first letter, which is several characters of the string when it is an emoji or a flag */
export function firstLetter(name: string) {
  const [first] = new Intl.Segmenter().segment(name)
  return first?.segment
}

/** A plain number of any size, with as many decimals as say something */
export function decimal(n: number) {
  const size = Math.abs(n)
  if (size >= 100) return int(n)
  return String(Number(size >= 1 ? n.toFixed(1) : n.toPrecision(3)))
}

const UNITS = [
  ['day', DAY],
  ['hour', 60 * MIN],
  ['minute', MIN],
  ['second', 1000],
] as const

/** A rough length of time in one unit, such as "12 seconds" or "3 days" */
export function roughly(ms: number) {
  const [unit, length] = UNITS.find(([, length]) => ms >= length) ?? UNITS.at(-1)!
  return count(Math.max(1, Math.floor(ms / length)), unit)
}

/** From here on, the first decimal says nothing. Just below it, a number would be rounded to 10.0. */
const WHOLE_FROM = 9.95

export const times = (ratio: number) => `${ratio >= WHOLE_FROM ? int(ratio) : ratio.toFixed(1)}×`

/** How often something happens, in the smallest unit that gives a number people can picture */
export function rate(total: number, minutes: number) {
  const perMinute = total / minutes
  const [unit, n]: [string, number] =
    perMinute >= 1 || total === 0
      ? ['minute', perMinute]
      : perMinute * 60 >= 1
        ? ['hour', perMinute * 60]
        : ['day', perMinute * 60 * 24]
  return `${n >= WHOLE_FROM ? int(n) : decimal(n)} per ${unit}`
}
export const QUICK_RANGES: Record<QuickRange, string> = {
  '5m': '5 minutes',
  '15m': '15 minutes',
  '30m': '30 minutes',
  '1h': '1 hour',
  '3h': '3 hours',
  '6h': '6 hours',
  '24h': '24 hours',
  '7d': '7 days',
  '30d': '30 days',
}

/** "last 6 hours", and "last hour" without the 1 */
const last = (range: QuickRange) => `last ${QUICK_RANGES[range].replace(/^1 /, '')}`

export function rangeLabel(range: Range) {
  if (isLive(range)) return last(range).replace('l', 'L')
  const { from, to } = windowOf(range)
  return span(from, to)
}

/** Such as "in the last 5 minutes", and "in the last hour" without the 1 */
export const lastMinutes = (m: number) => `in the last ${minutes(m).replace(/^1 /, '')}`

/** Close enough to say what is normal, such as 1,200 for 1,243 */
export const about = (n: number) => `about ${int(Number(n.toPrecision(2)))}`

/** A range inside a sentence, such as "12 requests in the last hour". */
export function duringRange(range: Range) {
  if (isLive(range)) return `in the ${last(range)}`
  const { from, to } = windowOf(range)
  return `between ${dateTime(from)} and ${dateTime(to)}`
}
export const signedMs = (n: number) => `${n > 0 ? '+' : '−'}${ms(Math.abs(n))}`

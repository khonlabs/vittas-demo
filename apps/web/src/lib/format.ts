import type { QuickRange, Range } from '@vitthas/contracts'
import { int, ms } from '@vitthas/core/format'
import { isLive, windowOf } from '@vitthas/core/time-range'
import { viewerClock } from './time-zone'

export { count, int, minutes, ms, percent } from '@vitthas/core/format'

export const time = (ts: number) => viewerClock().time(ts)
export const day = (ts: number) => viewerClock().day(ts)
export const dateTime = (ts: number) => viewerClock().dateTime(ts)
export const dateTimeSec = (ts: number) => viewerClock().dateTimeSec(ts)
export const span = (from: number, to: number) => viewerClock().span(from, to)

/** A plain number of any size, with as many decimals as say something */
export function decimal(n: number) {
  const size = Math.abs(n)
  return size >= 100 ? int(n) : String(Number(n.toFixed(size >= 1 ? 1 : 3)))
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

export function bytes(n: number) {
  const step = Math.min(Math.floor(Math.log10(Math.max(Math.abs(n), 1)) / 3), BYTE_UNITS.length - 1)
  return `${decimal(n / 1000 ** step)} ${BYTE_UNITS[step]}`
}

export const times = (ratio: number) => `${ratio.toFixed(1)}×`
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

/** A range inside a sentence, such as "12 requests in the last hour". */
export function duringRange(range: Range) {
  if (isLive(range)) return `in the ${last(range)}`
  const { from, to } = windowOf(range)
  return `between ${dateTime(from)} and ${dateTime(to)}`
}
export const signedMs = (n: number) => `${n > 0 ? '+' : '−'}${ms(Math.abs(n))}`

import type { Range } from '@vitthas/contracts'
import { int, ms } from '@vitthas/core/format'
import { viewerClock } from './time-zone'

export { count, int, minutes, ms, percent } from '@vitthas/core/format'

export const time = (ts: number) => viewerClock().time(ts)
export const timeSec = (ts: number) => viewerClock().timeSec(ts)
export const day = (ts: number) => viewerClock().day(ts)
export const dateTime = (ts: number) => viewerClock().dateTime(ts)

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
export const RANGE_LABELS: Record<Range, string> = {
  '1h': 'Last hour',
  '6h': 'Last 6 hours',
  '24h': 'Last 24 hours',
}
export const signedMs = (n: number) => `${n > 0 ? '+' : '−'}${ms(Math.abs(n))}`

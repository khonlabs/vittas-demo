import { type FixedRange, type QuickRange, QuickRangeSchema, type Range } from '@vitthas/contracts'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const LENGTHS: Record<QuickRange, number> = {
  '5m': 5 * MINUTE,
  '15m': 15 * MINUTE,
  '30m': 30 * MINUTE,
  '1h': HOUR,
  '3h': 3 * HOUR,
  '6h': 6 * HOUR,
  '24h': DAY,
  '7d': 7 * DAY,
  '30d': 30 * DAY,
}

const BUCKETS = [
  10 * SECOND,
  30 * SECOND,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  30 * MINUTE,
  HOUR,
  4 * HOUR,
  12 * HOUR,
  DAY,
  7 * DAY,
]
/** More bars than this are too thin to point at. */
const MAX_BUCKETS = 60

const bucketFor = (length: number) => BUCKETS.find((ms) => length / ms <= MAX_BUCKETS) ?? BUCKETS.at(-1)!

/** A time range [from, to). */
export type Window = { from: number; to: number }
export type TimeBuckets = Window & { bucketMs: number; buckets: number }

/** A live range ends now, so its data has to be read again. A fixed range always shows the same period. */
export const isLive = (range: Range): range is QuickRange => QuickRangeSchema.safeParse(range).success

function fixedWindow(range: FixedRange): Window {
  const [from, to] = range.split('-').map(Number) as [number, number]
  return { from, to }
}

/** Splits a range into bars. Those of a live range follow the clock, so they don't change on every refresh, and the last one is still running. */
export function windowOf(range: Range, now = Date.now()): TimeBuckets {
  if (!isLive(range)) {
    const { from, to } = fixedWindow(range)
    const bucketMs = bucketFor(to - from)
    return { from, to, bucketMs, buckets: Math.ceil((to - from) / bucketMs) }
  }
  const bucketMs = bucketFor(LENGTHS[range])
  const buckets = LENGTHS[range] / bucketMs
  const lastBucket = Math.floor(now / bucketMs) * bucketMs
  return { from: lastBucket - (buckets - 1) * bucketMs, to: now, bucketMs, buckets }
}

/** Stops a range where it is now, with the same bars. */
export function pause(range: Range, now = Date.now()): FixedRange {
  const { from, to } = windowOf(range, now)
  return `${from}-${to}`
}

/** The half hour around a moment, to see what else went on. */
export const around = (ts: number): FixedRange => `${ts - 15 * MINUTE}-${ts + 15 * MINUTE}`

/** The live range to go on with after a fixed one: the shortest that shows at least as much. */
export function resume(range: Range): QuickRange {
  if (isLive(range)) return range
  const { from, to } = fixedWindow(range)
  return QuickRangeSchema.options.find((quick) => LENGTHS[quick] >= to - from) ?? '30d'
}

/** How often to read a range again. A fixed one never changes, and in a long one a few seconds move nothing on the screen. */
export function refreshMs(range: Range): number | false {
  if (!isLive(range)) return false
  return Math.min(5 * MINUTE, Math.max(10 * SECOND, LENGTHS[range] / 720))
}

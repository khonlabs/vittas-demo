import type { Range } from '@vitthas/contracts'
import { type TimeBuckets, type Window, windowOf } from '@vitthas/core'

/** The part of a range that was selected on its chart, or all of it. */
export function selectedWindow({ range, from, to }: { range: Range } & Partial<Window>): Window {
  const all = windowOf(range)
  return { from: Math.max(all.from, from ?? all.from), to: Math.min(all.to, to ?? all.to) }
}

/** The index of the bucket for a point in time. A time outside the range gets an index without a bucket. */
export const slotOf = (column: string, { from, bucketMs }: TimeBuckets) =>
  `toInt64(floor((toUnixTimestamp64Milli(${column}) - ${from}) / ${bucketMs}))`

/** The preceding range of the same length. */
export const previousWindow = ({ from, to }: Window): Window => ({ from: from - (to - from), to: from })

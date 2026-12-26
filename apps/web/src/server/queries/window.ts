import type { TimeBuckets, Window } from '@vitthas/core'

/** The index of the bucket for a point in time. A time outside the range gets an index without a bucket. */
export const slotOf = (column: string, { from, bucketMs }: TimeBuckets) =>
  `toInt64(floor((toUnixTimestamp64Milli(${column}) - ${from}) / ${bucketMs}))`

/** The preceding range of the same length. */
export const previousWindow = ({ from, to }: Window): Window => ({ from: from - (to - from), to: from })

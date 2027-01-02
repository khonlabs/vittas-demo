import type { Slice } from './abrupt-change'

/** Requests this close together tend to be slow or fast together, such as when another program uses the machine */
export const PERIOD_MS = 10 * 60_000
/** How long the slices for `speedSwings` are. Periods can begin with any of them. */
export const SWING_SLICE_MS = PERIOD_MS / 5

const totalOf = (slices: Slice[]) => ({
  count: slices.reduce((sum, { count }) => sum + count, 0),
  sum: slices.reduce((sum, slice) => sum + slice.sum, 0),
  squares: slices.reduce((sum, { squares }) => sum + squares, 0),
})

/** One slice for each period, when a period begins this long after every full ten minutes of the clock */
const periodsOf = (slices: Slice[], offsetMs: number): Slice[] =>
  Array.from(Map.groupBy(slices, ({ at }) => Math.floor((at - offsetMs) / PERIOD_MS)).values(), (period) => ({
    at: period[0]!.at,
    ...totalOf(period),
  }))

/**
 * How much the speed of a route goes up and down by itself, while the same version runs.
 * Every list has the slices of one version, each at most `SWING_SLICE_MS` long.
 *
 * Without it, a thousand requests within a few slow minutes look like certain proof of a change.
 */
export function speedSwings(versions: Slice[][]): number {
  // Ten slow minutes that are in two periods look like twenty that are half as slow. They count as what they are where the periods fit best.
  const offsets = Array.from({ length: PERIOD_MS / SWING_SLICE_MS }, (_, step) => step * SWING_SLICE_MS)
  return Math.max(
    0,
    ...offsets.map((offsetMs) => varianceBetween(versions.map((slices) => periodsOf(slices, offsetMs)))),
  )
}

/** The variance of ln(duration) between periods that chance between single requests does not explain */
function varianceBetween(versions: Slice[][]) {
  // The unequal sizes of the periods make this the variance between groups of a one-way analysis of variance
  let [between, freeBetween, within, freeWithin, size] = [0, 0, 0, 0, 0]
  for (const periods of versions) {
    const { count, sum } = totalOf(periods)
    if (periods.length < 2) continue
    for (const period of periods) {
      const mean = period.sum / period.count
      between += period.count * (mean - sum / count) ** 2
      within += period.squares - period.count * mean ** 2
      freeWithin += period.count - 1
    }
    freeBetween += periods.length - 1
    size += count - periods.reduce((total, period) => total + period.count ** 2, 0) / count
  }
  if (freeBetween === 0 || freeWithin === 0) return 0
  return (between - (freeBetween * Math.max(0, within)) / freeWithin) / size
}

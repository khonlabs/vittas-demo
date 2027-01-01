import type { Slice } from './abrupt-change'

/** Requests this close together tend to be slow or fast together, such as when another program uses the machine */
export const PERIOD_MS = 10 * 60_000

const totalOf = (slices: Slice[]) => ({
  count: slices.reduce((sum, { count }) => sum + count, 0),
  sum: slices.reduce((sum, slice) => sum + slice.sum, 0),
})

/**
 * How much the speed of a route goes up and down by itself, while the same version runs.
 * This is the variance of ln(duration) between periods that chance between single requests does not explain.
 * Every list has one slice for each period of one version.
 *
 * Without it, a thousand requests within a few slow minutes look like certain proof of a change.
 */
export function speedSwings(versions: Slice[][]): number {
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
  return Math.max(0, (between - (freeBetween * Math.max(0, within)) / freeWithin) / size)
}

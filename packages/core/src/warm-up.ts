import type { Slice } from './abrupt-change'

/** How much longer the first call can take than one on a warm process. The steps are small enough to not matter. */
const STRENGTHS = [0, ...Array.from({ length: 17 }, (_, step) => 2 ** (step / 2 - 3))]
/** In standard errors. A warm-up that fits the requests about as well as the best one can be the real one too. */
const PLAUSIBLE = 0.5

/** The average of one over the square root of the number of a call, for the calls after the first `from` up to `to` */
const averageOf = (from: number, to: number) =>
  (2 * (Math.sqrt(to + 0.5) - Math.sqrt(from + 0.5))) / (to - from)

/**
 * The lowest ln(duration) that a route may be on its way to, by its requests since a process started, oldest first.
 *
 * A new process compiles its code and fills its caches and connections as it is called. That takes a number of calls
 * and not a number of minutes, so a quiet route can need an hour. What is left to gain shrinks with about the square root
 * of the calls so far, so where it ends can be seen long before the route gets there.
 */
export function lowestSettledSpeed(slices: Slice[]): number {
  const calls = slices.reduce((sum, { count }) => sum + count, 0)
  // Any end is possible
  if (calls < 3) return -Infinity
  let called = 0
  const points = slices.map(({ count, sum, squares }) => {
    const left = averageOf(called, called + count)
    called += count
    return { count, mean: sum / count, spread: Math.max(0, squares - sum ** 2 / count), left }
  })
  const total = (valueOf: (point: (typeof points)[number]) => number) =>
    points.reduce((sum, point) => sum + valueOf(point), 0)

  const fits = STRENGTHS.map((strength) => {
    const settledBy = ({ mean, left }: (typeof points)[number]) => mean - Math.log(1 + strength * left)
    const speed = total((point) => point.count * settledBy(point)) / calls
    return {
      speed,
      unexplained: total((point) => point.spread + point.count * (settledBy(point) - speed) ** 2),
    }
  })
  const least = Math.min(...fits.map(({ unexplained }) => unexplained))
  const noise = least / (calls - 2)
  const plausible = fits.filter(({ unexplained }) => unexplained <= least + PLAUSIBLE ** 2 * noise)
  return Math.min(...plausible.map(({ speed }) => speed)) - PLAUSIBLE * Math.sqrt(noise / calls)
}

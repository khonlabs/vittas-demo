/** A larger gap means the system clock was adjusted, or the machine just woke from sleep */
const MAX_DRIFT_MS = 2

let offset = performance.timeOrigin

/** The current moment. The time between two of them is right even when the system clock is adjusted in between. */
export const now = () => performance.now()

/**
 * A moment as epoch ms finer than 1 ms. `Date.now()` drops the fraction, so shorter steps would start at the same time and appear in the wrong order.
 * `Date.now()` is always behind the real time, so the largest difference seen is the closest to the truth.
 */
export function epochOf(moment: number) {
  const seen = Date.now() - now()
  offset = seen < offset - MAX_DRIFT_MS ? seen : Math.max(offset, seen)
  return offset + moment
}

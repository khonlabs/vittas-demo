import type { Change, Changes } from '@vittas/contracts'
import { failureChange, MIN_SAMPLES, wilson } from './compare'

/** The further these percentiles are apart, the more the one between them moves by itself */
export const AROUND_P95 = [0.925, 0.975] as const

/** What is known about all requests of a period */
export type Period = {
  count: number
  failures: number
  p95: number
  /** The percentiles of `AROUND_P95` */
  aroundP95: number[]
}

export const NO_PERIOD: Period = { count: 0, failures: 0, p95: 0, aroundP95: [] }

/** 99% confidence. The numbers are on the page all day, and a healthy app must not look like one that got worse. */
const Z = 2.58
/** 99.9%, because how spread the slowest requests are is an estimate itself */
const P95_Z = 3.29
/** Nobody would act on a smaller one, however certain it is */
const NOTABLE = 0.05

const directionOf = ({ low, high }: { low: number; high: number }, least: number): Change =>
  low > least ? 'up' : high < -least ? 'down' : 'same'

/** Requests come whenever they come, so half of them belong in each of two periods that are alike */
function countChange(before: number, now: number) {
  const { low, high } = wilson({ count: before + now, failures: now }, Z)
  // 105 requests after 100, as a share of both
  const notable = (1 + NOTABLE) / (2 + NOTABLE) - 0.5
  return directionOf({ low: low - 0.5, high: high - 0.5 }, notable)
}

/** How far ln(p95) is from the one of many more requests, from how densely the requests lie around it */
const spreadOfP95 = ({ count, aroundP95: [below = 0, above = 0] }: Period) =>
  (Math.sqrt(0.95 * 0.05) * Math.log(above / below)) / (AROUND_P95[1] - AROUND_P95[0]) / Math.sqrt(count)

/** Compared by ratio, like every other speed */
function p95Change(before: Period, now: Period) {
  if (Math.min(before.count, now.count) < MIN_SAMPLES) return 'same'
  const change = Math.log(now.p95 / before.p95)
  const margin = P95_Z * Math.hypot(spreadOfP95(before), spreadOfP95(now))
  return directionOf({ low: change - margin, high: change + margin }, Math.log(1 + NOTABLE))
}

/**
 * What changed from one period to the next by more than chance. Two periods of the same healthy app never have the same
 * numbers, and of 1,000 requests with a few failures the share of them often doubles by itself.
 */
export function changesOf(before: Period, now: Period): Changes {
  return {
    count: countChange(before.count, now.count),
    errorRate: directionOf(failureChange(before, now, Z), (NOTABLE * before.failures) / before.count),
    p95: p95Change(before, now),
  }
}

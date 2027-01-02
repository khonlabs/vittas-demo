import type { LayerTimes, RouteCompare, RouteSide } from '@vittas/contracts'
import { LAYERS } from '@vittas/semantics'

/** Summary numbers of a set of requests, enough to tell a real difference from another set apart from chance */
export type Sample = {
  count: number
  failures: number
  /**
   * Every time value comes from successful requests. Failed or rejected ones often end early or wait until they time out,
   * so counting them would make a new error look like a faster route.
   */
  successes: number
  p95: number
  /** Mean and variance of ln(duration). Latency has a long tail, so sets are compared by ratio and not by difference. */
  logMean: number
  logVariance: number
  /** How many periods of `PERIOD_MS` they came from. At least one, because even a minute can be a slow one. */
  periods: number
  /**
   * Where the time of a typical request goes: its usual share in each layer, of the time that `logMean` stands for. As an average in
   * milliseconds, one request that waited a minute for a payment would outweigh a query that got slower in all the others.
   */
  layers: LayerTimes
}

export const EMPTY_SAMPLE: Sample = {
  count: 0,
  failures: 0,
  successes: 0,
  p95: 0,
  logMean: 0,
  logVariance: 0,
  periods: 1,
  layers: {},
}

/** With fewer than this, the measured variance cannot be trusted */
export const MIN_SAMPLES = 20

/** 99.9% confidence, because every route is checked every minute and even a small chance of error becomes a false alarm every day */
const LATENCY_Z = 3.29
/** 95% confidence. The requests have shown the difference already, this only asks whether it stays once the process has warmed up. */
const SETTLED_Z = 1.64
/** It has to be certainly more than 20% slower to be worth reporting */
export const MEANINGFUL_RATIO = Math.log(1.2)
/** 95% confidence. An issue that is resolved too early opens again by itself, so this needs less proof than opening it. */
const RECOVERED_Z = 1.64
/** When a difference above 50% cannot be ruled out, the answer is unknown and not unchanged */
const UNNOTICED_RATIO = Math.log(1.5)
/** A route that answers in a few milliseconds can get several times slower without anyone noticing */
const MEANINGFUL_MS = 10

/** 99% confidence */
const ERROR_Z = 2.58
/** Once or twice in the first requests can be chance, even though the share looks high */
export const MIN_FAILURES = 5
export const MEANINGFUL_ERROR_RATE = 0.01
const UNNOTICED_ERROR_RATE = 0.1

export type LatencyChange = 'slower' | 'faster' | 'same' | 'unsure'
export type ErrorChange = 'more' | 'same' | 'unsure'

/** What is known about the speed of a route beyond the requests that are compared */
export type Habits = {
  /** How much it goes up and down by itself, from `speedSwings` */
  swings: number
  /** The lowest ln(duration) that it may be on its way to after the deploy, from `lowestSettledSpeed`. Null when it ran long before. */
  settled: number | null
}

/** The number on the screen has to change too, and not only the average behind it */
const isNoticeable = (from: number, to: number) =>
  to - from >= MEANINGFUL_MS && Math.log(to / from) > MEANINGFUL_RATIO

/**
 * Welch confidence interval of the ratio of time after to before, in ln units.
 * Requests within a few minutes are slow or fast together, so many of them in a short time prove less when a route has `swings`.
 */
function speedChange(before: Sample, after: Sample, swings: number, z: number) {
  const change = after.logMean - before.logMean
  const errorOf = ({ logVariance, successes, periods }: Sample) => logVariance / successes + swings / periods
  const margin = z * Math.sqrt(errorOf(before) + errorOf(after))
  return { low: change - margin, high: change + margin }
}

const hasEnough = (...samples: Sample[]) => samples.every(({ successes }) => successes >= MIN_SAMPLES)

export function judgeLatency(before: Sample, after: Sample, habits?: Habits): LatencyChange {
  if (!hasEnough(before, after)) return 'unsure'
  const { low, high } = speedChange(before, after, habits?.swings ?? 0, LATENCY_Z)
  if (low > MEANINGFUL_RATIO && isNoticeable(before.p95, after.p95))
    return staysSlower(before, habits?.settled ?? null) ? 'slower' : 'unsure'
  if (high < -MEANINGFUL_RATIO && isNoticeable(after.p95, before.p95)) return 'faster'
  return Math.max(Math.abs(low), Math.abs(high)) < UNNOTICED_RATIO ? 'same' : 'unsure'
}

/** Whether a route is still slower than before once it has warmed up */
const staysSlower = (before: Sample, settled: number | null) =>
  settled === null ||
  settled - before.logMean - SETTLED_Z * Math.sqrt(before.logVariance / before.successes) > MEANINGFUL_RATIO

/** Whether a route that got slower is back to its usual speed, or too close to it to matter */
export const isSpeedBack = (before: Sample, now: Sample, swings: number) =>
  hasEnough(before, now) && speedChange(before, now, swings, RECOVERED_Z).high < MEANINGFUL_RATIO

/** How many requests something happened to, out of all of them */
export type Share = Pick<Sample, 'count' | 'failures'>

/** Wilson confidence interval. Works with 0 failures or few requests. */
export function wilson({ count, failures }: Share, z: number) {
  const rate = failures / count
  const z2 = z ** 2 / count
  const center = rate + z2 / 2
  const spread = z * Math.sqrt((rate * (1 - rate)) / count + z2 / (4 * count))
  return { rate, low: (center - spread) / (1 + z2), high: (center + spread) / (1 + z2) }
}

/** Newcombe confidence interval of the difference between failure rates */
export function failureChange(before: Share, after: Share, z: number) {
  const [a, b] = [wilson(before, z), wilson(after, z)]
  const change = b.rate - a.rate
  return {
    low: change - Math.hypot(b.rate - b.low, a.high - a.rate),
    high: change + Math.hypot(b.high - b.rate, a.rate - a.low),
  }
}

export function judgeErrors(before: Share, after: Share): ErrorChange {
  if (before.count === 0 || after.count === 0) return 'unsure'
  const { low, high } = failureChange(before, after, ERROR_Z)
  if (low > MEANINGFUL_ERROR_RATE && after.failures >= MIN_FAILURES) return 'more'
  return high < UNNOTICED_ERROR_RATE ? 'same' : 'unsure'
}

const rateOf = ({ failures, count }: Share) => failures / count

/**
 * Whether a route that failed more often stopped doing so. `worst` is how it was after the change.
 * With a few dozen requests nobody can tell 0% from 2%, so most of the increase has to be gone and not all of it.
 */
export function isFailingOver(before: Share, worst: Share, now: Share) {
  if (before.count === 0 || worst.count === 0 || now.count === 0) return false
  const tolerated = Math.max(MEANINGFUL_ERROR_RATE, (rateOf(worst) - rateOf(before)) / 2)
  return judgeErrors(before, now) !== 'more' && failureChange(before, now, RECOVERED_Z).high < tolerated
}

/**
 * The highest chance of seeing `seen` out of `total` by accident when the usual share is `usual`, which is below what was seen.
 * This is the Chernoff upper bound, which works for a handful of requests and for hundreds of thousands.
 */
export function chanceOf(seen: number, total: number, usual: number) {
  const rate = seen / total
  const weigh = (a: number, b: number) => (a === 0 ? 0 : a * Math.log(a / b))
  return Math.exp(-total * (weigh(rate, usual) + weigh(1 - rate, 1 - usual)))
}

function verdictOf(errors: ErrorChange, latency: LatencyChange): RouteCompare['verdict'] {
  if (errors === 'more') return 'errors'
  if (latency === 'slower' || latency === 'faster') return latency
  return errors === 'unsure' || latency === 'unsure' ? 'unsure' : 'same'
}

/** The layer whose time in a typical request changed the most */
function topLayerOf(before: LayerTimes, after: LayerTimes) {
  const deltas = LAYERS.map((layer) => ({ layer, delta: (after[layer] ?? 0) - (before[layer] ?? 0) }))
  return deltas.reduce((top, next) => (Math.abs(next.delta) > Math.abs(top.delta) ? next : top))
}

const toSide = ({ count, failures, p95, layers }: Sample): RouteSide => ({
  count,
  p95,
  errorRate: count > 0 ? rateOf({ count, failures }) : 0,
  layers,
})

export type Comparison = Pick<RouteCompare, 'before' | 'after' | 'verdict' | 'topLayer' | 'topLayerDelta'> & {
  latency: LatencyChange
  errors: ErrorChange
}

/** Slower, failing more, or both */
export const isWorse = ({ latency, errors }: Pick<Comparison, 'latency' | 'errors'>) =>
  latency === 'slower' || errors === 'more'

export function compareSamples(before: Sample, after: Sample, habits?: Habits): Comparison {
  const latency = judgeLatency(before, after, habits)
  const errors = judgeErrors(before, after)
  const { layer, delta } = topLayerOf(before.layers, after.layers)
  return {
    before: toSide(before),
    after: toSide(after),
    verdict: verdictOf(errors, latency),
    topLayer: layer,
    topLayerDelta: delta,
    latency,
    errors,
  }
}

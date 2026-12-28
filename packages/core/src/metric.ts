import type { MetricKind } from '@vittas/contracts'
import type { Source } from './source'

/** The number of measurements in each bucket of a histogram, by the highest value the bucket holds. The last one is Infinity. */
export type Buckets = ReadonlyMap<number, number>

/**
 * One measurement that a point is made of, and the request it was taken in. OpenTelemetry calls it an exemplar.
 * Apps keep a few for each point, because the point itself is a total that no longer knows where it came from.
 */
export type Exemplar = {
  timeMs: number
  /** What was measured, or how much a counter went up */
  value: number
  traceId: string
  /** Null when the app only knew the request, not the step */
  spanId: string | null
}

/** One data point of a metric, whether it was sent as protobuf or JSON */
export type MetricPoint = Source & {
  metric: string
  description: string
  /** In UCUM, such as `By` or `ms` */
  unit: string
  kind: MetricKind
  /** Counts since the app started, so only the difference from the point before means something. False when it counts since the last export. */
  cumulative: boolean
  /** The process or container, because each one counts on its own */
  instance: string
  /** The library that measured it, because two of them can use the same name and each counts on its own */
  scope: string
  attributes: Record<string, string>
  /** When counting began. 0 when the app does not say. */
  startMs: number
  timeMs: number
  /** The measured value of a gauge or an amount, or the total of a counter */
  value: number
  /** Only histograms have these three */
  count: number
  sum: number
  buckets: Buckets
  /** Empty for a gauge and an amount, which are the state of the whole process */
  exemplars: Exemplar[]
}

/**
 * Estimates a value from the buckets of a histogram, such as 0.95 for the value that 95% of the measurements stay under.
 * Inside a bucket the measurements are assumed to be spread evenly, so the answer is as exact as the buckets are narrow.
 */
export function quantileOf(buckets: Buckets, level: number): number | null {
  const sorted = [...buckets].sort(([a], [b]) => a - b)
  const total = sorted.reduce((sum, [, count]) => sum + count, 0)
  if (total === 0) return null
  const rank = level * total
  let below = 0
  let lower = Math.min(0, sorted[0]![0])
  for (const [upper, count] of sorted) {
    if (count > 0 && below + count >= rank) {
      // Nothing is known about how far the last bucket reaches, so its lower edge is the only honest answer
      if (upper === Number.POSITIVE_INFINITY) return lower
      return lower + (upper - lower) * ((rank - below) / count)
    }
    below += count
    lower = upper
  }
  return lower
}

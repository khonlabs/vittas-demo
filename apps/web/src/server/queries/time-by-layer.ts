import { type ClickHouse, rawAs } from '@vittas/clickhouse'
import type { LayerTimes, Stats, TimeByLayer, TimeSpent } from '@vittas/contracts'
import type { TimeBuckets } from '@vittas/core'
import { everyBucket, type Rows, slot, STATS, toStats } from './requests'
import { slotOf } from './window'

/**
 * Which requests stand for each speed, from the fastest (0) to the slowest (1). Several, because a single one could be unusual, and
 * none far away, because a route that often answers from a cache has two kinds of requests.
 */
const AROUND = { p50: [0.4, 0.6], p95: [0.93, 0.97] } as const
type Speed = keyof typeof AROUND

/** With fewer requests than this, the slow one is only the slowest of them */
const ENOUGH_FOR_SLOW = 20

/** So that a request without a duration can be divided by it */
const SHORTEST_MS = 0.001

/** Requests whose durations are less than 2% apart are added up before anything else, so there is little to sort */
const STEP = `round(50 * log(greatest(duration_ms, ${SHORTEST_MS})))`

/**
 * The share of its duration that a request spent in each layer, on average over the requests around a percentile. Each of them
 * counts the same. In milliseconds, the slowest of them would count more than all the others.
 */
const sharesAround = (speed: Speed) => {
  const [low, high] = AROUND[speed]
  // A step can be half inside
  const inside = `greatest(0, least(up_to, ${high}) - greatest(up_to - part, ${low})) / ${high - low}`
  return rawAs<Record<string, number>, `${Speed}_shares`>(
    `sumMap(mapApply((layer, ms) -> (layer, ms / greatest(duration, ${SHORTEST_MS}) * ${inside}), times))`,
    `${speed}_shares`,
  )
}

type Split = {
  /** What tells the groups apart, in SQL */
  by: string
  /** `service_layers` leaves out the services that a request called */
  times?: 'layers' | 'service_layers'
}

/**
 * Where the time of a typical and of a slow request goes, for each group of requests. An average would describe neither: a few
 * requests that wait for minutes add more time to it than all the others together.
 *
 * Returns a function that wants the name of a group and its numbers. The times add up to the percentiles in them, so a bar says the same as the number next to it.
 */
export async function timeByLayer({ query }: ClickHouse, rows: Rows, { by, times = 'layers' }: Split) {
  const steps = rows()
    .select([
      rawAs<string, 'name'>(`toString(${by})`, 'name'),
      rawAs<number, 'step'>(STEP, 'step'),
      rawAs<number, 'requests'>('count()', 'requests'),
      rawAs<number, 'duration'>('sum(duration_ms)', 'duration'),
      rawAs<Record<string, number>, 'times'>(`sumMap(${times})`, 'times'),
    ])
    .groupBy(['name', 'step'])
  const ranked = query
    .from(steps)
    .select([
      'name',
      'duration',
      'times',
      rawAs<number, 'part'>('requests / sum(requests) OVER (PARTITION BY name)', 'part'),
      rawAs<number, 'up_to'>(
        'sum(requests) OVER (PARTITION BY name ORDER BY step) / sum(requests) OVER (PARTITION BY name)',
        'up_to',
      ),
    ])
  const found = await query
    .from(ranked)
    .select(['name', sharesAround('p50'), sharesAround('p95')])
    .groupBy('name')
    .execute()
  const groups = new Map(found.map((row) => [row.name, row]))

  return (name: string, { count, p50, p95 }: Pick<Stats, 'count' | 'p50' | 'p95'>): TimeByLayer => {
    const group = groups.get(name)
    if (!group) return NO_TIME
    return {
      p50: timesIn(group.p50_shares, p50),
      p95: count < ENOUGH_FOR_SLOW ? null : timesIn(group.p95_shares, p95),
    }
  }
}

export const NO_TIME: TimeByLayer = { p50: {}, p95: null }

/** Without the layers that only requests further away from the percentile used */
const timesIn = (shares: Record<string, number>, duration: number): LayerTimes =>
  Object.fromEntries(
    Object.entries(shares)
      .filter(([, share]) => share > 0)
      .map(([layer, share]) => [layer, share * duration]),
  )

export async function timeSpentOf(
  clickhouse: ClickHouse,
  rows: Rows,
  window: TimeBuckets,
): Promise<TimeSpent> {
  const buckets = rows()
    .select([slot(window), ...STATS])
    .groupBy('slot')
  const [found, layersOf] = await Promise.all([
    buckets.execute(),
    timeByLayer(clickhouse, rows, { by: slotOf('start_time', window) }),
  ])
  return {
    bucketMs: window.bucketMs,
    completeUntil: window.completeUntil,
    buckets: everyBucket(found, window, (row) => ({
      count: row?.total ?? 0,
      layers: row ? layersOf(String(row.slot), toStats(row)) : NO_TIME,
    })),
  }
}

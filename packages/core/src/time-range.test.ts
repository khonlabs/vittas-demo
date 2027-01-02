import { describe, expect, test } from 'bun:test'
import { QuickRangeSchema } from '@vittas/contracts'
import { completeBars, pause, refreshMs, resume, type TimeBuckets, windowOf } from './time-range'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOW = Date.UTC(2026, 11, 26, 14, 7, 21)

describe('a live range', () => {
  test('ends now, is as long as its name says, and has bars that can be pointed at', () => {
    for (const range of QuickRangeSchema.options) {
      const { from, to, bucketMs, buckets } = windowOf(range, NOW)
      expect(to).toBe(NOW)
      expect(from + buckets * bucketMs).toBeGreaterThanOrEqual(NOW)
      expect(buckets).toBeWithin(20, 61)
    }
    expect(windowOf('6h', NOW)).toMatchObject({ bucketMs: 10 * MINUTE, buckets: 36 })
    expect(windowOf('30d', NOW)).toMatchObject({ bucketMs: 12 * HOUR, buckets: 60 })
  })

  test('keeps its bars between two refreshes, so only the last one grows', () => {
    const before = windowOf('1h', NOW)
    expect(windowOf('1h', NOW + 10_000)).toEqual({
      ...before,
      to: NOW + 10_000,
      completeUntil: before.completeUntil + 10_000,
    })
    expect(windowOf('1h', NOW + before.bucketMs).from).toBe(before.from + before.bucketMs)
  })

  test('is read again more often when it is short', () => {
    expect([refreshMs('5m'), refreshMs('6h'), refreshMs('30d')]).toEqual([10_000, 30_000, 5 * MINUTE])
  })
})

describe('a fixed range', () => {
  test('covers exactly the period that was picked, whatever time it is', () => {
    const from = NOW - 100 * MINUTE
    const to = from + 25 * MINUTE
    expect(windowOf(`${from}-${to}`, NOW)).toEqual({
      from,
      to,
      bucketMs: 30_000,
      buckets: 50,
      completeUntil: to,
    })
    expect(refreshMs(`${from}-${to}`, NOW)).toBe(false)
  })

  test('that ends now is read again until its last requests have arrived', () => {
    const range = pause('5m', NOW)
    expect(refreshMs(range, NOW + 7_000)).toBe(10_000)
    expect(refreshMs(range, NOW + 9_000)).toBe(false)
  })

  test('still has a readable number of bars for a whole year', () => {
    const year = 366 * 24 * HOUR
    expect(windowOf(`${NOW - year}-${NOW}`, NOW).buckets).toBeWithin(20, 61)
  })
})

describe('the bars that have all of their numbers', () => {
  const missing = (window: TimeBuckets) => window.buckets - completeBars(window)

  test('are not the last two until the receiver has counted what was still open, then all but the last', () => {
    const barStart = Math.floor(NOW / 10_000) * 10_000
    expect(missing(windowOf('5m', barStart + 1_000))).toBe(2)
    expect(missing(windowOf('5m', barStart + 9_000))).toBe(1)
  })

  test('are all but the running one in a long range', () => {
    expect(missing(windowOf('30d', NOW))).toBe(1)
  })

  test('are all in a fixed range, unless it ends inside its last bar', () => {
    const from = NOW - 100 * MINUTE
    expect(missing(windowOf(`${from}-${from + 25 * MINUTE}`, NOW))).toBe(0)
    expect(missing(windowOf(`${from}-${from + 25 * MINUTE + 5_000}`, NOW))).toBe(1)
  })

  test('are none when the range has only just begun', () => {
    expect(completeBars(windowOf(`${NOW - 2_000}-${NOW}`, NOW))).toBe(0)
  })
})

test('pausing keeps the same bars, and going live again returns to the range from before', () => {
  for (const range of QuickRangeSchema.options) {
    const paused = pause(range, NOW)
    expect(windowOf(paused, NOW + HOUR)).toEqual({ ...windowOf(range, NOW), completeUntil: NOW })
    expect(resume(paused)).toBe(range)
  }
})

test('going live from a period of any length shows at least as much', () => {
  expect(resume(`${NOW - 2 * HOUR}-${NOW}`)).toBe('3h')
  expect(resume(`${NOW - 90 * 24 * HOUR}-${NOW}`)).toBe('30d')
})

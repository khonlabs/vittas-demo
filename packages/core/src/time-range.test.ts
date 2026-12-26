import { describe, expect, test } from 'bun:test'
import { QuickRangeSchema } from '@vitthas/contracts'
import { pause, refreshMs, resume, windowOf } from './time-range'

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
    expect(windowOf('1h', NOW + 10_000)).toEqual({ ...before, to: NOW + 10_000 })
    expect(windowOf('1h', NOW + before.bucketMs).from).toBe(before.from + before.bucketMs)
  })

  test('is read again more often when it is short', () => {
    expect([refreshMs('5m'), refreshMs('6h'), refreshMs('30d')]).toEqual([10_000, 30_000, 5 * MINUTE])
  })
})

describe('a fixed range', () => {
  test('covers exactly the period that was picked, whatever time it is', () => {
    const from = NOW - 100 * MINUTE
    const window = windowOf(`${from}-${from + 25 * MINUTE}`, NOW)
    expect(window).toEqual({ from, to: from + 25 * MINUTE, bucketMs: 30_000, buckets: 50 })
    expect(refreshMs(`${from}-${from + 25 * MINUTE}`)).toBe(false)
  })

  test('still has a readable number of bars for a whole year', () => {
    const year = 366 * 24 * HOUR
    expect(windowOf(`${NOW - year}-${NOW}`, NOW).buckets).toBeWithin(20, 61)
  })
})

test('pausing keeps the same bars, and going live again returns to the range from before', () => {
  for (const range of QuickRangeSchema.options) {
    const paused = pause(range, NOW)
    expect(windowOf(paused, NOW + HOUR)).toEqual(windowOf(range, NOW))
    expect(resume(paused)).toBe(range)
  }
})

test('going live from a period of any length shows at least as much', () => {
  expect(resume(`${NOW - 2 * HOUR}-${NOW}`)).toBe('3h')
  expect(resume(`${NOW - 90 * 24 * HOUR}-${NOW}`)).toBe('30d')
})

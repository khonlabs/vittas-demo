import { describe, expect, test } from 'bun:test'
import type { Slice } from './abrupt-change'
import { PERIOD_MS, speedSwings, SWING_SLICE_MS } from './speed-swings'

const SPREAD = 11
const REQUESTS = 22

/** Slices of one version in which a typical request took this long. Single requests differ from each other as well. */
const slicesOf = (msOfSlices: number[], sliceMs: number): Slice[] =>
  msOfSlices.map((ms, i) => {
    const values = Array.from({ length: REQUESTS }, (_, n) => Math.log(ms) + ((n * 7) % SPREAD) / SPREAD)
    return {
      at: i * sliceMs,
      count: REQUESTS,
      sum: values.reduce((sum, value) => sum + value, 0),
      squares: values.reduce((sum, value) => sum + value ** 2, 0),
    }
  })
/** One slice for each period */
const version = (...msOfPeriods: number[]) => slicesOf(msOfPeriods, PERIOD_MS)

describe('how much the speed of a route goes up and down by itself', () => {
  test('requests that differ from each other are no swings as long as the periods are alike', () => {
    expect(speedSwings([version(50, 50, 50, 50, 50)])).toBe(0)
  })

  test('periods in which every request is slow are', () => {
    const calm = speedSwings([version(50, 52, 48, 51, 49)])
    const wild = speedSwings([version(50, 90, 30, 50, 85)])
    expect(calm).toBeLessThan(0.01)
    // A typical period is off by 50%
    expect(Math.exp(Math.sqrt(wild))).toBeWithin(1.4, 1.8)
  })

  test('a version that was slower than the others is no swing, because a deploy changed that', () => {
    expect(speedSwings([version(50, 50, 50), version(400, 400, 400), version(50, 50, 50)])).toBe(0)
  })

  test('ten slow minutes count the same whenever they begin', () => {
    // Slow for 5 of every 20 slices, which is 10 of 40 minutes
    const swingsFrom = (start: number) =>
      speedSwings([
        slicesOf(
          Array.from({ length: 200 }, (_, i) => ((i + start) % 20 < 5 ? 120 : 50)),
          SWING_SLICE_MS,
        ),
      ])
    for (const start of [1, 2, 3, 4]) expect(swingsFrom(start)).toBeCloseTo(swingsFrom(0), 1)
  })

  test('a route without a past has none', () => {
    expect(speedSwings([])).toBe(0)
    expect(speedSwings([version(50), version(90)])).toBe(0)
  })
})

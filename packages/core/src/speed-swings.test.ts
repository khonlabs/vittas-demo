import { describe, expect, test } from 'bun:test'
import type { Slice } from './abrupt-change'
import { speedSwings } from './speed-swings'

const SPREAD = 11
const REQUESTS = 22

/** Periods of one version in which a typical request took this long. Single requests differ from each other as well. */
const version = (...msOfPeriods: number[]): Slice[] =>
  msOfPeriods.map((ms, at) => {
    const values = Array.from({ length: REQUESTS }, (_, i) => Math.log(ms) + ((i * 7) % SPREAD) / SPREAD)
    return {
      at,
      count: REQUESTS,
      sum: values.reduce((sum, value) => sum + value, 0),
      squares: values.reduce((sum, value) => sum + value ** 2, 0),
    }
  })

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

  test('a route without a past has none', () => {
    expect(speedSwings([])).toBe(0)
    expect(speedSwings([version(50), version(90)])).toBe(0)
  })
})

import { describe, expect, test } from 'bun:test'
import type { Slice } from './abrupt-change'
import { lowestSettledSpeed } from './warm-up'

const SPREAD = 11

/** One request per slice, some of them half as slow and some almost twice, with the median of `msOf` at its call */
const calls = (count: number, msOf: (call: number) => number): Slice[] =>
  Array.from({ length: count }, (_, at) => {
    const value = Math.log(msOf(at + 1)) + ((at * 7 + 5) % SPREAD) / SPREAD - 5 / SPREAD
    return { at, count: 1, sum: value, squares: value ** 2 }
  })
/** Four times as slow as usual on its first call, and a little faster with each one */
const warmingUpTo = (ms: number) => (call: number) => ms * (1 + 3 / Math.sqrt(call))
const settledMs = (slices: Slice[]) => Math.exp(lowestSettledSpeed(slices))

describe('where the speed of a route is heading after a start', () => {
  test('a route that is still warming up settles close to its usual speed, long before it gets there', () => {
    expect(settledMs(calls(60, warmingUpTo(10)))).toBeWithin(7, 11)
    expect(settledMs(calls(600, warmingUpTo(10)))).toBeWithin(9, 10.5)
  })

  test('a route that the new version made slower settles at the slower speed', () => {
    expect(settledMs(calls(60, warmingUpTo(30)))).toBeWithin(20, 33)
  })

  test('a route that was as fast from the first call on has settled already', () => {
    expect(settledMs(calls(60, () => 30))).toBeWithin(25, 31)
  })

  test('one or two requests say nothing about where a route settles', () => {
    expect(settledMs(calls(2, () => 30))).toBe(0)
    expect(settledMs([])).toBe(0)
  })

  test('many requests in one slice give about the same answer as one request in each', () => {
    const single = calls(400, warmingUpTo(10))
    const joined = Array.from({ length: 40 }, (_, index) =>
      single.slice(index * 10, index * 10 + 10).reduce((slice, next) => ({
        at: slice.at,
        count: slice.count + next.count,
        sum: slice.sum + next.sum,
        squares: slice.squares + next.squares,
      })),
    )
    expect(settledMs(joined) / settledMs(single)).toBeWithin(0.9, 1.1)
  })
})

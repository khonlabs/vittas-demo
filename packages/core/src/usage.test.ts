import { describe, expect, test } from 'bun:test'
import { estimateMonth, reachedPercent, type UsageDay } from './usage'

const NOON = Date.UTC(2026, 11, 21, 12)

/** The same size on every day of December from `first` to `last` */
const december = (first: number, last: number, bytes: number): UsageDay[] =>
  Array.from({ length: last - first + 1 }, (_, index) => ({
    day: `2026-12-${String(first + index).padStart(2, '0')}`,
    records: 1,
    bytes,
  }))

describe('the estimate for the end of a month', () => {
  test('continues with the average of the last 7 full days', () => {
    // 20 days are over and today is half over, so 10.5 days are left
    const days = [...december(1, 13, 0), ...december(14, 20, 100), ...december(21, 21, 50)]
    expect(estimateMonth(days, NOON)).toBe(700 + 50 + 10.5 * 100)
  })

  test('counts a day that stored nothing as part of the pace', () => {
    const days = [...december(1, 1, 0), ...december(14, 14, 700)]
    expect(estimateMonth(days, NOON)).toBe(700 + 10.5 * 100)
  })

  test('uses the last days of the previous month at the start of a new one', () => {
    expect(estimateMonth(december(1, 31, 100), Date.UTC(2027, 0, 1))).toBe(31 * 100)
  })

  test('waits for a full day, because the day the app was connected is not one', () => {
    expect(estimateMonth([], NOON)).toBeNull()
    expect(estimateMonth(december(21, 21, 100), NOON)).toBeNull()
    expect(estimateMonth(december(20, 21, 100), NOON)).toBeNull()
    expect(estimateMonth(december(19, 21, 100), NOON)).toBe(300 + 10.5 * 100)
  })
})

test('only the highest reached share of a limit counts', () => {
  expect(reachedPercent(49, 100, [50, 80, 100])).toBeNull()
  expect(reachedPercent(50, 100, [50, 80, 100])).toBe(50)
  expect(reachedPercent(95, 100, [50, 80, 100])).toBe(80)
  expect(reachedPercent(300, 100, [100, 50, 80])).toBe(100)
})

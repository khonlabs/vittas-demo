import { afterEach, expect, setSystemTime, test } from 'bun:test'
import { epochOf, now } from './clock'

const HOUR = 3_600_000

afterEach(() => {
  setSystemTime()
})

test('the first moment is as exact as later ones, so no step seems to outlive its request', () => {
  const first = now()
  expect(epochOf(first)).toBeCloseTo(performance.timeOrigin + first)
})

test('time is finer than 1 ms and never goes backwards', () => {
  const times = Array.from({ length: 1_000 }, () => epochOf(now()))
  expect(times).toEqual(times.toSorted((a, b) => a - b))
  expect(new Set(times).size).toBeGreaterThan(100)
  expect(Math.abs(times.at(-1)! - Date.now())).toBeLessThan(5)
})

test('follows the system clock when it is adjusted, and the time between two moments stays right', () => {
  const before = now()
  epochOf(before)
  setSystemTime(Date.now() - HOUR)
  expect(Math.abs(epochOf(now()) - Date.now())).toBeLessThan(5)
  expect(now() - before).toBeWithin(0, 1_000)
})

import { afterEach, expect, setSystemTime, test } from 'bun:test'
import { createLimit } from './limit'

const NOON = Date.parse('2027-01-01T12:00:00Z')
const MINUTE = 60_000

afterEach(() => setSystemTime())

test('a limit says how long to wait, and after that the next try is allowed', () => {
  const waitFor = createLimit(2, 60 * MINUTE)
  const at = (minute: number, key = 'mali') => {
    setSystemTime(NOON + minute * MINUTE)
    return waitFor(key)
  }
  expect([at(0), at(10)]).toEqual([0, 0])
  expect(at(20)).toBe(40 * MINUTE)
  // Trying again in between doesn't make it longer
  expect(at(59)).toBe(MINUTE)
  expect(at(59, 'tak')).toBe(0)
  expect([at(60), at(61), at(62)]).toEqual([0, 0, 58 * MINUTE])
})

import { expect, test } from 'bun:test'
import { downAt, isDown, isOverdue, UPTIME_STALE_MS, uptimeName, uptimeReason } from './uptime'

const MINUTE = 60_000

test('an address is named without what is the same everywhere', () => {
  expect(uptimeName('https://shop.example.com/')).toBe('shop.example.com')
  expect(uptimeName('http://localhost:4000/health?full=1')).toBe('localhost:4000/health?full=1')
})

test('a failed check says the HTTP status, or why there was none', () => {
  expect(uptimeReason({ statusCode: 503, error: null })).toBe('HTTP 503')
  expect(uptimeReason({ statusCode: null, error: 'Too many redirects' })).toBe('Too many redirects')
})

test('an address is down once two checks in a row failed, and nobody knows without the one before', () => {
  const failed = (minute: number) => ({ checkedAt: minute * MINUTE, up: false })
  expect(isDown(failed(1), { checkedAt: 0, up: true })).toBe(false)
  expect(isDown(failed(1), failed(0))).toBe(true)
  expect(isDown({ checkedAt: MINUTE, up: true }, failed(0))).toBe(false)
  expect(isDown(failed(0), undefined)).toBeNull()
  // The worker was stopped for an hour in between
  expect(isDown(failed(60), failed(0))).toBeNull()
})

test('a check is overdue once two in a row are missing', () => {
  expect(isOverdue(0, 5, 10 * MINUTE)).toBe(false)
  expect(isOverdue(0, 5, 12 * MINUTE)).toBe(true)
})

test('an address is what its latest checks said, until that is too old to know', () => {
  const minutes = Array.from({ length: 40 }, (_, minute) => minute * MINUTE)
  const values = downAt(minutes, [
    // In the middle of a minute, and that minute already counts
    { checkedAt: 1.5 * MINUTE, up: true },
    { checkedAt: 3 * MINUTE, up: false },
    { checkedAt: 4 * MINUTE, up: false },
  ]).map(({ reading }) => reading?.value ?? null)
  expect(values.slice(0, 6)).toEqual([null, 0, 0, 0, 1, 1])
  expect(values.lastIndexOf(1)).toBe(4 + UPTIME_STALE_MS / MINUTE - 1)
  expect(values.at(-1)).toBeNull()
})

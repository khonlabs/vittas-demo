import { expect, test } from 'bun:test'
import { downAt, UPTIME_STALE_MS, uptimeName, uptimeReason } from './uptime'

test('an address is named without what is the same everywhere', () => {
  expect(uptimeName('https://shop.example.com/')).toBe('shop.example.com')
  expect(uptimeName('http://localhost:4000/health?full=1')).toBe('localhost:4000/health?full=1')
})

test('a failed check says the HTTP status, or why there was none', () => {
  expect(uptimeReason({ statusCode: 503, error: null })).toBe('HTTP 503')
  expect(uptimeReason({ statusCode: null, error: 'Too many redirects' })).toBe('Too many redirects')
})

test('an address is what its latest check said, until that is too old to know', () => {
  const MINUTE = 60_000
  const minutes = Array.from({ length: 40 }, (_, minute) => minute * MINUTE)
  const values = downAt(minutes, [
    // In the middle of a minute, and that minute already counts
    { checkedAt: 1.5 * MINUTE, up: true },
    { checkedAt: 3 * MINUTE, up: false },
  ]).map(({ value }) => value)
  expect(values.slice(0, 5)).toEqual([null, 0, 0, 1, 1])
  expect(values.lastIndexOf(1)).toBe(3 + UPTIME_STALE_MS / MINUTE - 1)
  expect(values.at(-1)).toBeNull()
})

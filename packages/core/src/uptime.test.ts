import { expect, test } from 'bun:test'
import { uptimeName, uptimeReason } from './uptime'

test('an address is named without what is the same everywhere', () => {
  expect(uptimeName('https://shop.example.com/')).toBe('shop.example.com')
  expect(uptimeName('http://localhost:4000/health?full=1')).toBe('localhost:4000/health?full=1')
})

test('a failed check says the HTTP status, or why there was none', () => {
  expect(uptimeReason({ statusCode: 503, error: null })).toBe('HTTP 503')
  expect(uptimeReason({ statusCode: null, error: 'Too many redirects' })).toBe('Too many redirects')
})

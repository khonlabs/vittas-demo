import { afterAll, expect, test } from 'bun:test'
import { probe } from './probe'

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    if (new URL(request.url).pathname === '/loop') return Response.redirect('/loop')
    await Bun.sleep(1000)
    return new Response()
  },
})
afterAll(() => server.stop(true))

const options = { signal: new AbortController().signal, fetch, retryAfterMs: 1 }

test('an address that takes too long is down, and the reason says how long that is', async () => {
  const result = await probe(server.url.href, { ...options, timeoutMs: 100 })
  expect(result).toMatchObject({ up: false, statusCode: null, error: 'No answer within 0.1 seconds' })
})

test('an address that keeps redirecting is down', async () => {
  const result = await probe(`${server.url}loop`, options)
  expect(result).toMatchObject({ up: false, error: 'Too many redirects' })
})

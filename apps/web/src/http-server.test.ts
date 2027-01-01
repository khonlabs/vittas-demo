import { afterAll, beforeEach, expect, test } from 'bun:test'
import { gunzipSync } from 'node:zlib'
import { startHttpServer } from './http-server'
import { CLIENT_ADDRESS_HEADER } from './server/client-address'

const SECRET = 'secret'.repeat(1000)
const logged: string[] = []
const log = { info() {}, warn() {}, error: (message: string) => void logged.push(message) }

let answer: (request: Request) => Response | Promise<Response>
const start = (isBehindProxy: boolean) =>
  startHttpServer({
    port: 0,
    files: import.meta.dir,
    isBehindProxy,
    fetch: (request) => answer(request),
    log,
  })
const server = start(false)
await server.ready()

const html = (body: BodyInit) =>
  new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } })
const get = (init: RequestInit = {}, path = '/') => fetch(new URL(path, server.url), init)
/** As it comes over the network, before the browser makes it readable */
const getRaw = (headers: Record<string, string> = {}) => {
  const init = { decompress: false, headers: { 'accept-encoding': 'gzip, deflate, br', ...headers } }
  return get(init)
}
const encodingOf = async (headers?: Record<string, string>) =>
  (await getRaw(headers)).headers.get('content-encoding')

beforeEach(() => {
  logged.length = 0
  answer = () => html(SECRET)
})
afterAll(() => server.close(true))

test('nothing stays in the browser for after signing out, and no other site can put it in a frame', async () => {
  const { headers } = await get()
  expect(headers.get('cache-control')).toBe('no-store')
  expect(headers.get('content-security-policy')).toBe("frame-ancestors 'none'")
  const file = await get({}, '/main.ts')
  expect(file.headers.get('cache-control')).toBe('max-age=31536000, immutable')
  expect(file.headers.get('x-content-type-options')).toBe('nosniff')
})

test('pages and JSON are compressed, but not what is small, encrypted or sent as it happens', async () => {
  const page = await getRaw()
  expect(page.headers.get('content-encoding')).toBe('gzip')
  expect(gunzipSync(await page.bytes()).toString()).toBe(SECRET)

  answer = () => Response.json({ SECRET })
  const json = await getRaw()
  expect(json.headers.get('content-encoding')).toBe('gzip')
  expect(JSON.parse(gunzipSync(await json.bytes()).toString())).toEqual({ SECRET })

  answer = () => Response.json({ ok: true })
  expect(await encodingOf()).toBeNull()
  for (const type of ['application/octet-stream', 'text/event-stream']) {
    answer = () => new Response(SECRET, { headers: { 'content-type': type } })
    expect(await encodingOf()).toBeNull()
  }
})

test('a page that another site opens is not compressed, because its size could give away a secret in it', async () => {
  expect(await encodingOf({ 'sec-fetch-site': 'same-origin' })).toBe('gzip')
  expect(await encodingOf({ 'sec-fetch-site': 'none' })).toBe('gzip')
  expect(await encodingOf({ 'sec-fetch-site': 'same-site' })).toBeNull()
  expect(await encodingOf({ 'sec-fetch-site': 'cross-site' })).toBeNull()
})

test('the first part of a page arrives while the server still works on the rest', async () => {
  const rest = Promise.withResolvers<void>()
  answer = () =>
    html(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode('<h1>First</h1>'))
          await rest.promise
          controller.enqueue(new TextEncoder().encode('<p>Second</p>'))
          controller.close()
        },
      }),
    )
  const reader = (await get()).body!.pipeThrough(new TextDecoderStream()).getReader()
  expect((await reader.read()).value).toBe('<h1>First</h1>')
  rest.resolve()
  expect((await reader.read()).value).toBe('<p>Second</p>')
})

test('only the parts of an import may be large', async () => {
  answer = async (request) => {
    await request.json()
    return new Response('read')
  }
  const body = JSON.stringify('x'.repeat(2 * 1024 * 1024))
  const post = (path: string, body: BodyInit) => get({ method: 'POST', body }, path)
  expect((await post('/api/imports/1/parts/0', body)).status).toBe(200)
  expect((await post('/api/organizations', body)).status).toBe(413)
  // Without its length in front
  expect((await post('/api/organizations', new Blob([body]).stream())).status).toBe(413)
  expect((await post('/api/imports/1/parts/0', body.repeat(5))).status).toBe(413)
  expect(logged).toEqual([])
})

test('the app hears who sent a request from the server, and never from the sender', async () => {
  const proxied = start(true)
  await proxied.ready()
  answer = async (request) => {
    await request.text()
    return new Response(request.headers.get(CLIENT_ADDRESS_HEADER))
  }
  const senderOf = async ({ url }: typeof server, path: string, init: RequestInit) => {
    const headers = {
      [CLIENT_ADDRESS_HEADER]: '198.51.100.1',
      'x-forwarded-for': '198.51.100.2, 203.0.113.7',
    }
    return (await fetch(new URL(path, url), { ...init, headers })).text()
  }
  try {
    for (const [path, init] of [
      ['/api/session', {}],
      ['/api/sign-up', { method: 'POST', body: '{}' }],
      ['/api/imports/1/parts/0', { method: 'PUT', body: 'part' }],
    ] as const) {
      expect(await senderOf(server, path, init)).toMatch(/^(127\.0\.0\.1|::1)$/)
      expect(await senderOf(proxied, path, init)).toBe('203.0.113.7')
    }
  } finally {
    await proxied.close(true)
  }
})

test('who leaves early is not in the log, but a failure is', async () => {
  answer = async ({ signal }) => {
    await Bun.sleep(100)
    signal.throwIfAborted()
    throw new Error('Broken')
  }
  for (const init of [{}, { method: 'POST', body: '{}' }])
    await get({ ...init, signal: AbortSignal.timeout(30) }).catch(() => {})
  await Bun.sleep(150)
  expect(logged).toEqual([])
  expect((await get()).status).toBe(500)
  expect(logged).toEqual(['Request failed'])
})

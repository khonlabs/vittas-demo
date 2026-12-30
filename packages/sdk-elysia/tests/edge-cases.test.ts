import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { always, launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

const APP = `${import.meta.dir}/edge-cases-app.ts`

const APPS = (['bun', 'node'] as const).flatMap((runtime) =>
  ['default', 'precompile', 'dynamic'].map((setting) => ({ runtime, setting })),
)

const JSON_BODY = { method: 'POST', headers: { 'content-type': 'application/json' } }

const REQUESTS: (readonly [path: string, init?: RequestInit])[] = [
  ['/resolve/option'],
  ['/resolve/list'],
  ['/resolve/macro'],
  ['/resolve/made'],
  ['/resolve/guard'],
  ['/derive/option'],
  ['/constant/text'],
  ['/constant/text/'],
  ['/constant/text', { method: 'HEAD' }],
  ['/constant/text', { method: 'POST' }],
  ['/constant/page'],
  ['/constant/response'],
  ['/constant/promise'],
  ['/constant/promise-response'],
  ['/constant/object/7'],
  ['/constant/file'],
  ['/ไทย'],
  ['/users/me'],
  ['/users/7'],
  ['/files/a'],
  ['/files/a/b'],
  ['/anything', { method: 'OPTIONS' }],
  ['/settings'],
  ['/all'],
  ['/all', { method: 'PUT' }],
  ['/optional'],
  ['/optional/7'],
  ['/shared/one'],
  ['/shared/two'],
  ['/frozen'],
  ['/empty-hook'],
  ['/service'],
  ['/own-response'],
  ['/function'],
  ['/changed'],
  ['/stream/status'],
  ['/stream/hook'],
  ['/stream/peek'],
  ['/stream/status', { method: 'HEAD' }],
  ['/spread?secret=1'],
  ['/cookie', { headers: { cookie: 'id=forged.signature' } }],
  ['/throw/text'],
  ['/checked', { ...JSON_BODY, body: '{"amount":1}' }],
  ['/checked', { ...JSON_BODY, body: '{"amount":"x"}' }],
  ['/checked', { ...JSON_BODY, body: '{"amount":' }],
  ['/private', { ...JSON_BODY, body: '{"amount":"x"}' }],
  ['/private', { ...JSON_BODY, body: '{"amount":' }],
  ['/context'],
  ['/plugin/constant'],
  ['/plugin/hello/a%20b'],
  ['/plugin/hello/%E0%A4%A'],
  ['/mounted/deep/path'],
]

/** Elysia cannot answer these. On Node.js that ends the process, also without the SDK. */
const UNANSWERED = ['/throw/undefined', '/throw/null', '/hook/broken']

/** Bun adds the last two to answers that it sends without calling the app. With the SDK it calls the app, or nothing could count the request. */
const ADDED_BY_BUN = new Set(['date', 'etag', 'last-modified'])

describe.each(APPS)('an Elysia app with the SDK, on $runtime, $setting', ({ runtime, setting }) => {
  let traced: TracedApp
  let plain: TracedApp
  beforeAll(async () => {
    const launch = (env: Record<string, string>) =>
      launchTracedApp(APP, { runtime, env: { SETTING: setting, ...env } })
    ;[traced, plain] = await Promise.all([launch({}), launch({ OTEL_SDK_DISABLED: 'true' })])
  })
  afterAll(() => Promise.all([traced, plain].map((app) => app[Symbol.asyncDispose]())))

  async function answerOf({ url }: TracedApp, [path, init]: (typeof REQUESTS)[number]) {
    const response = await fetch(url + path, init).catch((error: { code: string }) => error.code)
    if (typeof response === 'string') return { path, method: init?.method, failed: response }
    const headers = [...response.headers]
      .filter(([name]) => !ADDED_BY_BUN.has(name))
      .map((header) => header.join(': '))
      .toSorted((a, b) => a.localeCompare(b))
    // Bun names the files of a page after what is in them and where it runs
    const body = (await response.text()).replaceAll(/page-\w+/g, 'page')
    return { path, method: init?.method, status: response.status, headers, body }
  }

  test.concurrent('every request gets the same answer as without it, the first time and later', async () => {
    const requests =
      runtime === 'bun' ? [...REQUESTS, ...UNANSWERED.map((path) => [path] as const)] : REQUESTS
    for (let round = 0; round < 2; round++) {
      const answersOf = (app: TracedApp) => Promise.all(requests.map((request) => answerOf(app, request)))
      const [withSdk, without] = await Promise.all([answersOf(traced), answersOf(plain)])
      expect(withSdk).toEqual(without)
    }
    expect(traced.logs).not.toContain('[vittas]')
  })

  test.concurrent('a constant answer has its route, however the caller writes the path', async () => {
    const constants: [path: string, name: string, init?: RequestInit][] = [
      ['/constant/text', 'GET /constant/text'],
      ['/constant/text/', 'GET /constant/text'],
      ['/constant/object/7', 'GET /constant/object/:id'],
      ['/%E0%B9%84%E0%B8%97%E0%B8%A2', 'GET /ไทย'],
      ['/plugin/constant', 'GET /plugin/constant'],
      ['/plugin/hello/7', 'GET /plugin/hello/:name'],
      ['/users/7', 'GET /users/:id'],
      ['/users/a%2Fb/', 'GET /users/:id'],
      ['/files/a', 'GET /files/:name'],
      ['/files/a/b', 'GET /files/*'],
      ['/anything', 'OPTIONS /*', { method: 'OPTIONS' }],
    ]
    // On Node.js Elysia sends the text of a Promise only once, so asking for it here would change the answers above
    if (runtime === 'bun') constants.push(['/constant/promise', 'GET /constant/promise'])
    // Elysia finds no route for a `HEAD` when it does not compile
    if (setting !== 'dynamic') constants.push(['/constant/text', 'HEAD /constant/text', { method: 'HEAD' }])
    const traces = constants.map(async ([path, name, init]) => {
      const { status, outline } = await traced.request(path, init)
      expect(status).toBe(200)
      expect(outline.slice(0, 2)).toEqual([`request ${name}`, `  handler ${name}`])
    })
    await Promise.all(traces)
    const forged = await traced.request('/cookie', { headers: { cookie: 'id=forged.signature' } })
    expect(forged.outline).toEqual(['request GET /cookie', '  pipe verify cookies'])
  })

  test.concurrent(
    'a request that the caller gives up is there with its route, without an answer',
    async () => {
      await fetch(`${traced.url}/waiting/7`, { signal: AbortSignal.timeout(100) }).catch(() => {})
      const [request] = await traced.collector.waitFor((spans) =>
        spans.filter(({ kind, name }) => kind === 'server' && name === 'GET /waiting/:id'),
      )
      expect(request).toMatchObject({ failed: false })
      expect(request!.attributes).not.toHaveProperty('http.response.status_code')
    },
  )

  test.concurrent('only a body that Elysia read is one that could not be read', async () => {
    const { status, spans } = await traced.request('/settings')
    expect(status).toBe(500)
    const [exception, ...others] = spans.flatMap(({ exceptions }) => exceptions)
    expect(others).toEqual([])
    expect(exception!['exception.type']).toBe('SyntaxError')
  })

  test.concurrent(
    'what fails after the connection became a WebSocket does not fail the request for it',
    async () => {
      const socket = new WebSocket(`${traced.url.replace('http', 'ws')}/unwelcome`)
      const [opening] = await traced.collector.waitFor((spans) =>
        spans.filter(({ name }) => name === 'WS /unwelcome open'),
      )
      socket.close()
      expect(opening).toMatchObject({ failed: true })
      const [request] = await traced.collector.waitFor((spans) =>
        spans.filter(({ kind, name }) => kind === 'server' && name === 'GET /unwelcome'),
      )
      const steps = traced.collector.spans.filter(({ traceId }) => traceId === request!.traceId)
      expect(steps.filter(({ failed, exceptions }) => failed || exceptions.length > 0)).toEqual([])
    },
  )

  test.concurrent('no hook, error or name has what the caller sent, whatever the app answers', async () => {
    const refused = ['{"amount":"secret"}', '{"secret":', 'secret'].map(async (body) => {
      const { status, spans } = await traced.request('/private', { ...JSON_BODY, body })
      // A 5xx is what sends the message of an error. Elysia leaves the hooks of a route out when it does not compile.
      if (setting !== 'dynamic') expect(status).toBe(500)
      expect(spans.some((span) => span.exceptions.length > 0)).toBe(status >= 500)
      expect(Bun.inspect(spans)).not.toContain('secret')
    })
    await Promise.all(refused)
    // The second request has the name that the first one gave to the hook
    for (let round = 0; round < 2; round++) {
      const { spans } = await traced.request('/spread?secret=1')
      expect(Bun.inspect(spans)).not.toContain('secret')
    }
  })

  test.concurrent('a stream has one step, wherever it comes from', async () => {
    const stepsOf = async (path: string) => {
      const { outline } = await traced.request(path)
      return always(outline).slice(1)
    }
    const [fromStatus, fromHook, peeked] = await Promise.all([
      stepsOf('/stream/status'),
      stepsOf('/stream/hook'),
      stepsOf('/stream/peek'),
    ])
    expect(fromStatus).toEqual(['  handler GET /stream/status', '  handler stream response'])
    expect(fromHook).toEqual(['  guard beforeHandle', '  handler stream response'])
    expect(peeked).toContain('  handler GET /stream/peek')
    // Elysia reads the first part itself. When that fails on Node.js, an app that is not compiled ends.
    if (runtime === 'node' && setting === 'dynamic') return
    const { spans } = await traced.request('/stream/unopened')
    expect(spans.flatMap((span) => span.exceptions)).toHaveLength(1)
  })

  test.concurrent.if(runtime === 'bun')(
    'an error that Elysia cannot answer is still one of the app',
    async () => {
      const traces = UNANSWERED.map(async (path) => {
        const { status, spans } = await traced.request(path)
        expect(status).toBe(500)
        expect(spans.filter((span) => span.failed).length).toBeGreaterThan(1)
        expect(spans.find((span) => span.kind === 'server')).toMatchObject({
          failed: true,
          attributes: { 'http.response.status_code': '500' },
        })
      })
      await Promise.all(traces)
    },
  )

  test.concurrent('routes that share their options each have their own name', async () => {
    for (const path of ['/one', '/two']) {
      const socket = new WebSocket(traced.url.replace('http', 'ws') + path)
      const answer = Promise.withResolvers<unknown>()
      socket.addEventListener('open', () => socket.send('hello'))
      socket.addEventListener('message', answer.resolve)
      await answer.promise
      socket.close()
      await traced.collector.waitFor((spans) => spans.filter(({ name }) => name === `WS ${path} message`))
    }
  })

  test.concurrent('a WebSocket gets the same messages as without it', async () => {
    const messageOf = async ({ url }: TracedApp, path: string) => {
      const socket = new WebSocket(url.replace('http', 'ws') + path)
      const answer = Promise.withResolvers<string>()
      socket.addEventListener('open', () => socket.send('hello'))
      socket.addEventListener('message', ({ data }) => answer.resolve(String(data)))
      socket.addEventListener('close', ({ code }) => answer.resolve(`closed with ${code}`))
      return answer.promise.finally(() => socket.close())
    }
    for (const path of ['/one', '/two', '/resolved']) {
      const [withSdk, without] = await Promise.all([messageOf(traced, path), messageOf(plain, path)])
      expect(withSdk).toBe(without)
    }
  })
})

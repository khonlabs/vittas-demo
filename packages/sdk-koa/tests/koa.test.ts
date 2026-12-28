import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { always, launchTracedApp, sizesOf, type TracedApp } from '@vittas/testing/traced-app'

const post = (body: unknown, headers = {}): RequestInit => ({
  method: 'POST',
  body: JSON.stringify(body),
  headers: { 'content-type': 'application/json', ...headers },
})
const signedIn = { authorization: 'Bearer ok' }

const LAUNCHES = [
  ['bun', 'koa'],
  ['node', 'koa'],
  ['node', 'koa-2'],
] as const

const launch = (runtime: 'bun' | 'node', library: string, env?: Record<string, string>) =>
  launchTracedApp(`${import.meta.dir}/app.ts`, { runtime, env: { KOA: library, ...env } })

describe.each(LAUNCHES)('Koa app on %s with %s', (runtime, library) => {
  let bank: Bun.Server<undefined>
  let app: TracedApp

  beforeAll(async () => {
    bank = Bun.serve({ port: 0, fetch: () => Response.json({ paid: true }) })
    app = await launch(runtime, library, { BANK_URL: `http://127.0.0.1:${bank.port}` })
  })
  afterAll(async () => {
    await app[Symbol.asyncDispose]()
    await bank.stop(true)
  })

  type Spans = Awaited<ReturnType<TracedApp['request']>>['spans']
  const requestOf = (spans: Spans) => spans.find((span) => span.kind === 'server')!
  const failuresOf = (spans: Spans) => spans.filter((span) => span.failed).map((span) => span.name)
  /** Every request of this app passes these, and they show up again only when they did something */
  const COMMON = /^ {2}(?:middleware (?:toJson|render|middleware)|pipe bodyParser)( after next\(\))?$/
  const ownLines = (outline: string[]) => always(outline).filter((line) => !COMMON.test(line))

  test.concurrent('one request shows every function in the order it passed them', async () => {
    const { body, outline, spans } = await app.request('/orders/7/pay', post({ amount: 1 }, signedIn))
    expect(JSON.parse(body)).toEqual({ id: 7, paid: true })
    expect(outline.slice(0, 2)).toEqual(['request POST /orders/:id/pay', '  middleware toJson'])
    expect(ownLines(outline)).toEqual([
      'request POST /orders/:id/pay',
      '  guard checkSession',
      '  middleware saveUsage',
      '  pipe validateBody',
      '  handler POST /orders/:id/pay',
      '    provider orders.pay',
      `      external GET 127.0.0.1:${bank.port}/charges/:id`,
      '  middleware saveUsage after next()',
    ])
    const natives = new Map(spans.map((span) => [span.name, span.native]))
    expect(natives.get('checkSession')).toBe('auth middleware')
    expect(spans.find((span) => span.layer === 'handler')!.native).toBe('route handler')
  })

  test.concurrent('middleware does not count the time of what is behind it', async () => {
    const { spans } = await app.request('/orders/7/pay', post({ amount: 1 }, signedIn))
    const timeOf = (name: string) => spans.find((span) => span.name === name)!.durationMs
    expect(timeOf('checkSession')).toBeGreaterThanOrEqual(1)
    expect(timeOf('saveUsage') + timeOf('saveUsage after next()')).toBeLessThan(requestOf(spans).durationMs)
  })

  test.concurrent('the request span has the route, status and framework, but no query string', async () => {
    const { spans } = await app.request('/orders/7?token=secret')
    const request = requestOf(spans)
    expect(request.resource['fw.name']).toBe('koa')
    expect(request.attributes).toMatchObject({
      'http.request.method': 'GET',
      'http.route': '/orders/:id',
      'http.response.status_code': '200',
      'url.path': '/orders/:id',
    })
    expect(JSON.stringify(spans.map((span) => span.attributes))).not.toContain('secret')
  })

  test.concurrent('the request span has how many bytes came in and went out', async () => {
    const [paid, stream] = await Promise.all([
      app.request('/orders/7/pay', post({ amount: 1 }, signedIn)),
      app.request('/export'),
    ])
    expect(sizesOf(paid)).toEqual(['{"amount":1}'.length, paid.body.length])
    expect(stream.body).toBe('first,second')
    expect(sizesOf(stream)).toEqual([0, undefined])
  })

  test.concurrent('a rejected request keeps its route and ends at the guard that rejected it', async () => {
    const { status, outline, spans } = await app.request('/orders/7/pay', post({ amount: 1 }))
    expect(status).toBe(401)
    expect(ownLines(outline)).toEqual(['request POST /orders/:id/pay', '  guard checkSession'])
    expect(failuresOf(spans)).toEqual([])
    expect(spans.find((span) => span.layer === 'guard')!.attributes['error.type']).toBe('UnauthorizedError')
  })

  test.concurrent('a request that never reaches the router has the route that it was for', async () => {
    const { status, spans } = await app.request('/private/invoices/7')
    expect(status).toBe(401)
    expect(requestOf(spans).attributes['http.route']).toBe('/private/invoices/:id')
  })

  test.concurrent('a rejected body shows which fields broke which rule, and never their values', async () => {
    const { status, spans } = await app.request(
      '/orders/7/pay',
      post({ amount: 'my secret', card: 1 }, signedIn),
    )
    expect(status).toBe(400)
    const step = spans.find((span) => span.name === 'validateBody')!
    expect(step.attributes['fw.invalid']!.split('\n')).toEqual([
      'amount: Expected number',
      'undeclared field',
    ])
    expect(step.failed).toBe(false)
    expect(JSON.stringify(spans.map((span) => span.attributes))).not.toContain('my secret')
  })

  test.concurrent('an unexpected error is recorded once, where it happened', async () => {
    const { status, spans } = await app.request('/orders/500')
    expect(status).toBe(500)
    const recorded = spans.filter((span) => span.exceptions.length > 0)
    expect(recorded.map((span) => span.name)).toEqual(['orders.find'])
    expect(recorded[0]!.exceptions[0]).toMatchObject({
      'exception.type': 'Error',
      'exception.message': 'The database did not answer',
    })
    expect(failuresOf(spans).toSorted()).toEqual(['GET /orders/:id', 'getOrder', 'orders.find'])
  })

  test.concurrent('an error that the app answers with 4xx is not a failure of the handler', async () => {
    const [meant, turned] = await Promise.all([app.request('/teapot'), app.request('/orders/404')])
    expect(meant.status).toBe(418)
    expect(failuresOf(meant.spans)).toEqual([])
    // The error itself does not say 404, only the first function of the app does
    expect(turned.status).toBe(404)
    const handler = turned.spans.find((span) => span.layer === 'handler')!
    expect(handler.failed).toBe(false)
    expect(handler.attributes['error.type']).toBe('OrderMissing')
  })

  test.concurrent('an answer that Koa cannot write is a failure of writing it', async () => {
    const { status, spans } = await app.request('/circle')
    expect(status).toBe(500)
    const recorded = spans.filter((span) => span.exceptions.length > 0)
    expect(recorded.map((span) => [span.layer, span.name])).toEqual([['request', 'write response']])
  })

  test.concurrent('a parameter function that takes long is a step', async () => {
    const { outline } = await app.request('/orders/wait')
    expect(outline).toContain('  pipe param id')
  })

  test.concurrent('a router with a prefix says where its steps are', async () => {
    const { body, outline, spans } = await app.request('/tenants/acme/members/7')
    expect(JSON.parse(body)).toEqual({ tenant: 'acme', member: '7' })
    expect(ownLines(outline)).toEqual([
      'request GET /tenants/:tenant/members/:member',
      '  middleware loadTenant',
      '  handler GET /tenants/:tenant/members/:member',
    ])
    expect(spans.find((span) => span.layer === 'handler')!.attributes['fw.module']).toBe(
      '/tenants/:tenant/members',
    )
  })

  test.concurrent('an app inside another shows its own functions', async () => {
    const { body, outline } = await app.request('/reports/daily')
    expect(body).toBe('report /daily')
    expect(outline.filter((line) => line.includes('getReport'))).toHaveLength(1)
  })

  test.concurrent('making a view and a large answer are steps of their own', async () => {
    const [view, large] = await Promise.all([app.request('/view'), app.request('/large')])
    expect(view.body).toBe('Hello Ada')
    expect(ownLines(view.outline)).toEqual([
      'request GET /view',
      '  handler GET /view',
      '    request render view',
    ])
    expect(large.outline.at(-1)).toBe('  request write response')
  })

  test.concurrent.each([
    ['GET', '/', '/'],
    ['HEAD', '/', '/'],
    ['GET', '/status', '/status'],
    ['GET', '/files/a/b.txt', String.raw`/^\/files\/(.+)$/`],
    ['GET', '/posts/1/comments/2', '/posts/:post/comments/:comment'],
    ['GET', '/skipped', '/skipped'],
    ['GET', '/nope', undefined],
    ['DELETE', '/orders/7', undefined],
  ])('%s %s has the route %s', async (method, path, route) => {
    const { spans } = await app.request(path, { method })
    expect(requestOf(spans).attributes['http.route']).toBe(route!)
  })
})

/** Answers that depend on how the app treats its functions, its errors and its streams */
const REQUESTS: [path: string, init?: RequestInit][] = [
  ['/'],
  ['/orders/7'],
  ['/orders/404'],
  ['/orders/500'],
  ['/orders/7/pay', post({ amount: 1 })],
  ['/orders/7/pay', post({ amount: 'one' }, signedIn)],
  ['/orders/7/pay', post({ amount: 1, note: 'x'.repeat(200) }, signedIn)],
  ['/teapot'],
  ['/view'],
  ['/large'],
  ['/circle'],
  ['/export'],
  ['/health'],
  ['/files/a.txt'],
  ['/skipped'],
  ['/tenants/acme/members/7'],
  ['/posts/1/comments/2'],
  ['/reports/daily'],
  ['/private/invoices/7'],
  ['/nope'],
  ['/', { method: 'HEAD' }],
  ['/', { method: 'OPTIONS' }],
  ['/', { method: 'DELETE' }],
]

test.each(LAUNCHES)(
  'an app on %s with %s gives the same answers as without the SDK',
  async (runtime, library) => {
    await using without = await launch(runtime, library, { OTEL_EXPORTER_OTLP_HEADERS: '' })
    await using traced = await launch(runtime, library)
    const answersOf = ({ url }: TracedApp) =>
      Promise.all(
        REQUESTS.map(async ([path, init]) => {
          const response = await fetch(url + path, init)
          const headers = [...response.headers].filter(([name]) => name !== 'date')
          return { path, status: response.status, headers, body: await response.text() }
        }),
      )
    expect(await answersOf(traced)).toEqual(await answersOf(without))
    expect(without.collector.spans).toEqual([])
  },
)

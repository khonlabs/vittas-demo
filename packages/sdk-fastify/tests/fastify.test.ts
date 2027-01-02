import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { always, launchTracedApp, outline, sizesOf, type TracedApp } from '@vittas/testing/traced-app'

const post = (body: unknown, headers = {}): RequestInit => ({
  method: 'POST',
  body: JSON.stringify(body),
  headers: { 'content-type': 'application/json', ...headers },
})
const signedIn = { authorization: 'Bearer ok' }

const RUNTIMES = ['bun', 'node'] as const

const launch = (runtime: 'bun' | 'node', env?: Record<string, string>) =>
  launchTracedApp(`${import.meta.dir}/app.ts`, { runtime, env })

describe.each(RUNTIMES)('Fastify app on %s', (runtime) => {
  let bank: Bun.Server<undefined>
  let app: TracedApp

  beforeAll(async () => {
    bank = Bun.serve({ port: 0, fetch: () => Response.json({ paid: true }) })
    app = await launch(runtime, { BANK_URL: `http://127.0.0.1:${bank.port}` })
  })
  afterAll(async () => {
    await app[Symbol.asyncDispose]()
    await bank.stop(true)
  })

  type Spans = Awaited<ReturnType<TracedApp['request']>>['spans']
  const requestOf = (spans: Spans) => spans.find((span) => span.kind === 'server')!
  const failuresOf = (spans: Spans) => spans.filter((span) => span.failed).map((span) => span.name)
  /** Every request of this app passes these after its handler */
  const COMMON = /^ {2}middleware (?:addTiming|saveUsage)$/
  const ownLines = (lines: string[]) => always(lines).filter((line) => !COMMON.test(line))

  test.concurrent('one request shows every function in the order it passed them', async () => {
    const { body, outline: lines, spans } = await app.request('/orders/7/pay', post({ amount: 1 }, signedIn))
    expect(JSON.parse(body)).toEqual({ id: 7, paid: true })
    expect(ownLines(lines)).toEqual([
      'request POST /orders/:id/pay',
      '  guard checkSession',
      '  middleware loadCustomer',
      '  handler POST /orders/:id/pay',
      '    provider orders.pay',
      `      external GET 127.0.0.1:${bank.port}/charges/:id`,
    ])
    expect(lines).toContain('  middleware addTiming')
    const natives = new Map(spans.map((span) => [span.name, span.native]))
    expect(natives.get('checkSession')).toBe('onRequest hook')
    expect(natives.get('loadCustomer')).toBe('preHandler hook')
    expect(natives.get('addTiming')).toBe('onSend hook')
    expect(spans.find((span) => span.layer === 'handler')!.native).toBe('route handler')
  })

  test.concurrent('a hook does not count the time of what comes after it', async () => {
    const { spans } = await app.request('/orders/7/pay', post({ amount: 1 }, signedIn))
    const endOf = (name: string) => {
      const span = spans.find((each) => each.name === name)!
      return span.startNano + BigInt(Math.floor(span.durationMs * 1e6))
    }
    const handler = spans.find((span) => span.layer === 'handler')!
    expect(endOf('checkSession')).toBeLessThanOrEqual(handler.startNano + 100_000n)
    expect(endOf('loadCustomer')).toBeLessThanOrEqual(handler.startNano + 100_000n)
  })

  test.concurrent('the request span has the route, status and framework, but no query string', async () => {
    const { spans } = await app.request('/orders/7?token=secret')
    const request = requestOf(spans)
    expect(request.resource['fw.name']).toBe('fastify')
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
    const { status, outline: lines, spans } = await app.request('/orders/7/pay', post({ amount: 1 }))
    expect(status).toBe(401)
    expect(ownLines(lines)).toEqual(['request POST /orders/:id/pay', '  guard checkSession'])
    // The hooks that send the answer come after the guard, not inside it
    expect(lines).toContain('  middleware addTiming')
    expect(failuresOf(spans)).toEqual([])
  })

  test.concurrent(
    'a failure counts as one next to the plugin for Express, which hides that an answer was sent',
    async () => {
      const { status, spans } = await app.request('/legacy/7')
      expect(status).toBe(500)
      expect(requestOf(spans).attributes['http.response.status_code']).toBe('500')
      expect(failuresOf(spans)).toEqual(['orders.find', 'GET /legacy/:id', 'GET /legacy/:id'])
    },
  )

  test.concurrent('what happens between the handler and the answer is not a second handler', async () => {
    const { spans } = await app.request('/reported')
    const handlers = spans.filter((span) => span.layer === 'handler')
    expect(handlers.map((span) => span.name)).toEqual(['failLoudly'])
    expect(spans.map((span) => span.name)).toContain('write response')
  })

  test.concurrent('a hook that another plugin adds to a route is a step too', async () => {
    const { status, spans } = await app.request('/limited')
    expect(status).toBe(429)
    const [rejected] = spans.filter((span) => span.attributes['error.type'])
    expect(rejected!.native).toBe('onRequest hook')
    expect(requestOf(spans).attributes['http.route']).toBe('/limited')
  })

  test.concurrent('a rejected body shows which fields broke which rule, and never their values', async () => {
    const { status, spans } = await app.request('/orders/7/pay', post({ amount: 'my secret' }, signedIn))
    expect(status).toBe(400)
    const step = spans.find((span) => span.name === 'validate body')!
    expect([step.layer, step.native, step.failed]).toEqual(['pipe', 'schema validation', false])
    expect(step.attributes['fw.invalid']).toBe('body.amount: Expected number')
    expect(JSON.stringify(spans.map((span) => span.attributes))).not.toContain('my secret')
  })

  test.concurrent('a body that cannot be read is a rejection by the parser', async () => {
    const { status, spans } = await app.request('/orders/7/pay', {
      ...post({}, signedIn),
      body: '{"amount":',
    })
    expect(status).toBe(400)
    const parser = spans.find((span) => span.name === 'parse body')!
    expect([parser.layer, parser.native, parser.failed]).toEqual(['pipe', 'content type parser', false])
    expect(parser.attributes['error.type']).toBeString()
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
    // The error itself does not say 404, only the error handler does
    expect(turned.status).toBe(404)
    const handler = turned.spans.find((span) => span.layer === 'handler')!
    expect(handler.failed).toBe(false)
    expect(handler.attributes['error.type']).toBe('OrderMissing')
  })

  test.concurrent('an error handler that passes an error on is not blamed for it', async () => {
    const { status, outline: lines, spans } = await app.request('/passed-on')
    expect(status).toBe(500)
    expect(lines).toContain('  middleware toJson')
    expect(failuresOf(spans).toSorted()).toEqual(['GET /passed-on', 'GET /passed-on'])
  })

  test.concurrent('a handler that answers later is measured until it does', async () => {
    const [answered, failed] = await Promise.all([app.request('/callback'), app.request('/callback-error')])
    expect(answered.spans.find((span) => span.layer === 'handler')!.durationMs).toBeGreaterThanOrEqual(2)
    expect(failed.status).toBe(500)
    const handler = failed.spans.find((span) => span.layer === 'handler')!
    expect(handler.exceptions[0]!['exception.message']).toBe('The callback failed')
  })

  test.concurrent('an answer that Fastify cannot write is a failure of writing it', async () => {
    const { status, spans } = await app.request('/circle')
    expect(status).toBe(500)
    const recorded = spans.filter((span) => span.exceptions.length > 0)
    expect(recorded.map((span) => [span.layer, span.name])).toEqual([['request', 'write response']])
  })

  test.concurrent('a plugin with a prefix says where its steps are', async () => {
    const { body, outline: lines, spans } = await app.request('/tenants/acme/members/7')
    expect(JSON.parse(body)).toEqual({ tenant: 'acme', member: '7' })
    expect(ownLines(lines)).toEqual([
      'request GET /tenants/:tenant/members/:member',
      '  middleware loadTenant',
      '  handler GET /tenants/:tenant/members/:member',
    ])
    for (const name of ['loadTenant', 'GET /tenants/:tenant/members/:member']) {
      const step = spans.find((span) => span.name === name && span.kind === 'internal')!
      expect(step.attributes['fw.module']).toBe('/tenants/:tenant/members')
    }
  })

  test.concurrent('making a view and a large answer are steps of their own', async () => {
    const [view, large] = await Promise.all([app.request('/view'), app.request('/large')])
    expect(view.body).toStartWith('<p>Hello Ada</p>')
    expect(ownLines(view.outline).slice(0, 2)).toEqual(['request GET /view', '  handler GET /view'])
    expect(large.outline).toContain('  request write response')
  })

  /** Steps that run after the answer are not there yet when the request is */
  const stepNamed = async (name: string, { spans }: { spans: Spans }) => {
    const { traceId } = requestOf(spans)
    const [step] = await app.collector.waitFor((all) =>
      all.filter((span) => span.traceId === traceId && span.name === name),
    )
    return step!
  }

  test.concurrent('a hook after the answer is measured until it is done', async () => {
    const answered = await app.request('/')
    const step = await stepNamed('saveUsage', answered)
    expect(step.durationMs).toBeGreaterThanOrEqual(15)
  })

  test.concurrent(
    'an error after a 404 is a failure, because it is not why the answer was a 404',
    async () => {
      const answered = await app.request('/late')
      const step = await stepNamed('onResponse hook', answered)
      expect([step.failed, step.statusMessage]).toEqual([true, 'The usage was not saved'])
      expect(requestOf(answered.spans).failed).toBe(false)
    },
  )

  test.concurrent('a query that the handler returns runs inside the handler', async () => {
    const { body, outline: lines } = await app.request('/query')
    expect(JSON.parse(body)).toEqual({ found: 1 })
    expect(ownLines(lines)).toEqual(['request GET /query', '  handler findFirst', '    provider orders.find'])
  })

  test.concurrent(
    'a request that the app sends to itself does not change the route of the one around it',
    async () => {
      const { outline: lines, spans } = await app.request('/inject')
      expect(requestOf(spans).attributes['http.route']).toBe('/inject')
      expect(ownLines(lines).slice(0, 3)).toEqual([
        'request GET /inject',
        '  handler askItself',
        '    handler getOrder',
      ])
    },
  )

  test.concurrent('a route for several methods is called after the one of the request', async () => {
    const { outline: lines } = await app.request('/both', { method: 'PATCH' })
    expect(ownLines(lines)).toEqual(['request PATCH /both', '  handler PATCH /both'])
  })

  /** The trace of a caller that leaves in the middle of an upload */
  async function traceOfLeaving(path: string) {
    const traceId = crypto.randomUUID().replaceAll('-', '')
    const caller = connect(Number(new URL(app.url).port), 'localhost')
    const headers = ['host: a', 'content-type: application/x-part', 'content-length: 100']
    const parent = `traceparent: 00-${traceId}-00f067aa0ba902b7-01`
    caller.write([`POST ${path} HTTP/1.1`, ...headers, parent, '', 'a part'].join('\r\n'))
    setTimeout(() => caller.destroy(), 50)
    const ofTrace = (all: Spans) => all.filter((span) => span.traceId === traceId)
    await app.collector.waitFor((all) => ofTrace(all).filter((span) => span.kind === 'server'))
    // Until the function is done and its steps have been sent
    await Bun.sleep(1_500)
    const spans = ofTrace(app.collector.spans)
    expect(spans.map((span) => span.name)).toContain('saveFile')
    return spans
  }
  const errorsOf = (spans: Spans) =>
    spans.flatMap(({ exceptions }) => exceptions.map((exception) => exception['exception.message']))

  test.concurrent.each(['/part/upload', '/part/wrapped'])(
    'a caller that leaves during %s is no failure',
    async (path) => {
      const spans = await traceOfLeaving(path)
      expect(failuresOf(spans)).toEqual([])
      expect(errorsOf(spans)).toEqual([])
    },
  )

  test.concurrent.each(['/part/bug', '/part/callback'])(
    'an error of the app in %s counts once, also when the caller has left',
    async (path) => {
      const spans = await traceOfLeaving(path)
      expect(failuresOf(spans)).toEqual(['saveFile after the caller left'])
      expect(errorsOf(spans)).toEqual(['The disk is full'])
    },
  )

  test.concurrent.each([
    '/lost/database',
    '/lost/service',
    '/lost/slow',
    '/lost/database/wrapped',
    '/lost/service/wrapped',
    '/lost/limited/wrapped',
  ])('%s is a failure of the app, whether the caller is there or has left', async (path) => {
    const body = { method: 'POST', body: 'whole', headers: { 'content-type': 'application/x-part' } }
    const [waited, left] = await Promise.all([app.request(path, body), traceOfLeaving(path)])
    expect(waited.status).toBe(500)
    expect(failuresOf(waited.spans)).toContain('saveFile')
    expect(failuresOf(left)).toContain('saveFile after the caller left')
    expect(errorsOf(left).length).toBeGreaterThan(0)
  })

  test.concurrent('a caller that leaves early adds no steps that never ran', async () => {
    const traceId = crypto.randomUUID().replaceAll('-', '')
    const leaving = fetch(`${app.url}/leave`, {
      headers: { traceparent: `00-${traceId}-00f067aa0ba902b7-01` },
      signal: AbortSignal.timeout(50),
    })
    await expect(leaving).rejects.toThrow()
    await app.collector.waitFor((all) =>
      all.filter((span) => span.traceId === traceId && span.kind === 'server'),
    )
    // Until the handler is done and its steps have been sent
    await Bun.sleep(1_500)
    const spans = app.collector.spans.filter((span) => span.traceId === traceId)
    const lines = outline(spans)
    expect(ownLines(lines)).toEqual(['request GET /leave', '  handler takeTime'])
    expect(lines).not.toContain('  request write response')
  })

  test.concurrent.each([
    ['answers with a 500', {}],
    ['puts inside an error of its own', { 'x-wrap': 'yes' }],
  ])('a wrong input that the app %s is not sent', async (_, headers) => {
    const { status, spans } = await app.request('/quote', post({ iban: 'my secret' }, headers))
    expect(status).toBe(500)
    const messages = spans.flatMap((span) => span.exceptions.map((error) => error['exception.message']))
    expect(new Set(messages)).toEqual(new Set(['The schema does not allow this body']))
    expect(JSON.stringify(spans, (__, value) => (typeof value === 'bigint' ? 0 : value))).not.toContain(
      'secret',
    )
  })

  test.concurrent('a WebSocket that the app refuses has the status that its caller got', async () => {
    const traceId = crypto.randomUUID().replaceAll('-', '')
    const headers = { traceparent: `00-${traceId}-00f067aa0ba902b7-01` }
    const socket = new WebSocket(`${app.url.replace('http', 'ws')}/chat/private`, { headers })
    socket.addEventListener('error', () => {})
    const [request] = await app.collector.waitFor((all) =>
      all.filter((span) => span.traceId === traceId && span.kind === 'server'),
    )
    expect(request).toMatchObject({ name: 'GET /chat/private', failed: false })
    expect(request!.attributes).toMatchObject({ 'http.response.status_code': '401' })
    expect(request!.attributes).not.toHaveProperty('fw.answered_ms')
  })

  test.concurrent('a message of a WebSocket is a trace of its own', async () => {
    const socket = new WebSocket(`${app.url.replace('http', 'ws')}/chat`)
    await new Promise((resolve) => socket.addEventListener('open', resolve))
    const answered = new Promise<unknown>((resolve) =>
      socket.addEventListener('message', ({ data }) => resolve(data)),
    )
    socket.send('hi')
    expect(await answered).toBe('received')
    socket.close()
    const spans = await app.collector.waitFor((all) => {
      const job = all.find((span) => span.name === 'chat message')
      return job && all.filter((span) => span.traceId === job.traceId)
    })
    expect(outline(spans)).toEqual(['job chat message', '  provider orders.find'])
  })

  test.concurrent.each([
    ['GET', '/', '/'],
    ['HEAD', '/', '/'],
    ['GET', '/raw', '/raw'],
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
  ['/orders/7/pay', { ...post({}, signedIn), body: '{"amount":' }],
  [
    '/orders/7/pay',
    { method: 'POST', body: 'text', headers: { 'content-type': 'text/x-unknown', ...signedIn } },
  ],
  ['/teapot'],
  ['/passed-on'],
  ['/callback'],
  ['/callback-error'],
  ['/view'],
  ['/large'],
  ['/circle'],
  ['/export'],
  ['/limited'],
  ['/raw'],
  ['/tenants/acme/members/7'],
  ['/nope'],
  ['/', { method: 'HEAD' }],
  ['/', { method: 'OPTIONS' }],
  ['/', { method: 'DELETE' }],
]

test.each(RUNTIMES)('an app on %s gives the same answers as without the SDK', async (runtime) => {
  await using without = await launch(runtime, { OTEL_EXPORTER_OTLP_HEADERS: '' })
  await using traced = await launch(runtime)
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
})

test.each(RUNTIMES)('whatever an app on %s does, it works the same as without the SDK', async (runtime) => {
  const start = (env?: Record<string, string>) =>
    launchTracedApp(`${import.meta.dir}/same-app.ts`, { runtime, env })
  await using without = await start({ OTEL_SDK_DISABLED: 'true' })
  await using traced = await start()
  const names = (await (await fetch(`${without.url}/cases`)).json()) as string[]
  const answersOf = async ({ url }: TracedApp) => {
    const answers: Record<string, unknown> = {}
    // One after the other, because the last ones ask what happened before
    for (const path of [...names.map((name) => `/cases/${name}`), '/mistakes', '/escaped']) {
      const response = await fetch(url + encodeURI(path))
      const { date, ...headers } = Object.fromEntries(response.headers)
      answers[path] = { status: response.status, headers, body: await response.text() }
    }
    return answers
  }
  const [withSdk, plain] = await Promise.all([answersOf(traced), answersOf(without)])
  expect(withSdk).toEqual(plain)
  expect(traced.logs).not.toContain('[vittas]')
})

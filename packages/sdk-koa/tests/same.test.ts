import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { type CollectedSpan, launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

const COMBINATIONS = [
  { runtime: 'bun', koa: 'koa', router: '@koa/router' },
  { runtime: 'node', koa: 'koa', router: '@koa/router' },
  { runtime: 'node', koa: 'koa-2', router: 'koa-router-10' },
] as const

/** In this order, because some change their app and some ask what the whole process has seen so far */
const REQUESTS: Record<string, string[]>[] = [
  { telemetry: ['/'], functions: ['/'], changes: ['/', '/open', '/add', '/'], generator: ['/'] },
  { 'broken listener': ['/'], unhandled: ['/'], 'own onerror': ['/', '/circle'] },
  {
    throws: ['/undefined', '/null', '/text', '/object', '/headers', '/exposed', '/upstream', '/direct'],
    next: ['/', '/twice', '/twice-caught', '/race', '/forgotten', '/forgotten-caught', '/value', '/then'],
  },
  { throws: ['/async/undefined', '/async/null'], next: ['/shared', '/lazy'], unhandled: ['/'] },
  {
    bodies: [
      '/broken-stream',
      '/web-stream',
      '/response',
      '/bigint',
      '/null',
      '/buffer',
      '/raw',
      '/early',
      '/to-json',
      '/none',
    ],
    unhandled: ['/'],
  },
  { callback: ['/'], outcomes: ['/'], views: ['/x'], odd: ['/'] },
  {
    routers: [
      '/orders/7',
      '/orders/new',
      '/orders/7/lines',
      '/users/5',
      '/users',
      '/api/v1/5',
      '/api/v1',
      '/joined/3',
      '/exclusive/special',
      '/exclusive/3',
      '/nope',
    ],
  },
  {
    lists: ['/'],
    'public routes': ['/login', '/orders'],
    'own ways': ['/', '/view', '/fails', '/fields', '/direct', '/strange'],
    'own compose': ['/'],
  },
  {
    'answers errors': ['/twice', '/fails'],
    'another list': ['/'],
    instrumented: ['/orders'],
    'made functions': ['/converted', '/checked'],
    mounted: ['/api/orders/7', '/web/orders/7'],
    joined: ['/orders/7'],
    languages: ['/en/users/7', '/users/7'],
    'goes on': ['/orders/7', '/other', '/replace'],
    'most specific': ['/orders/new', '/orders/7'],
    'tries again': ['/'],
  },
  { inside: ['/reports'], twice: ['/twice/1'], kept: ['/', '/', '/count'] },
  { 'many listeners': ['/'], warnings: ['/'] },
]

/** Longer than the shortest work that the apps leave behind */
const SETTLE_MS = 10

describe.each(COMBINATIONS)('a Koa app on $runtime with $koa and $router', ({ runtime, koa, router }) => {
  let traced: TracedApp
  let plain: TracedApp
  beforeAll(async () => {
    const launch = (env: Record<string, string>) =>
      launchTracedApp(`${import.meta.dir}/same-app.ts`, {
        runtime,
        env: { KOA: koa, ROUTER: router, ...env },
      })
    ;[traced, plain] = await Promise.all([launch({}), launch({ OTEL_SDK_DISABLED: 'true' })])
  })
  afterAll(() => Promise.all([traced, plain].map((app) => app[Symbol.asyncDispose]())))

  /** An answer that breaks off, or that Koa 2 never ends, counts too */
  async function answerOf({ url }: TracedApp, app: string, path: string) {
    try {
      const response = await fetch(url + path, { headers: { app }, signal: AbortSignal.timeout(1_000) })
      const { date, ...headers } = Object.fromEntries(response.headers)
      const body = await response.text().catch(() => 'broke off')
      return { status: response.status, headers, body }
    } catch {
      return 'no answer'
    }
  }

  async function answersOf(traceable: TracedApp) {
    const answers: unknown[] = []
    for (const [app, paths] of REQUESTS.flatMap((requests) => Object.entries(requests)))
      for (const path of paths) {
        answers.push([app, path, await answerOf(traceable, app, path)])
        await Bun.sleep(SETTLE_MS)
      }
    return answers
  }

  /** The trace of a request, whatever comes back */
  async function traceOf(app: string, path: string, headers = {}): Promise<CollectedSpan[]> {
    const traceId = crypto.randomUUID().replaceAll('-', '')
    const traceparent = `00-${traceId}-00f067aa0ba902b7-01`
    const signal = AbortSignal.timeout(1_000)
    await fetch(traced.url + path, { headers: { app, traceparent, ...headers }, signal })
      .then((response) => response.text())
      .catch(() => {})
    return spansOf(traceId)
  }

  const spansOf = (traceId: string) =>
    traced.collector.waitFor((all) => {
      const spans = all.filter((span) => span.traceId === traceId)
      return spans.some(({ kind }) => kind === 'server') ? spans : undefined
    })

  const requestOf = (spans: CollectedSpan[]) => spans.find(({ kind }) => kind === 'server')!
  /** Without the step that is only there when the machine is slow */
  const namesOf = (spans: CollectedSpan[]) =>
    spans
      .map(({ name }) => name)
      .filter((name) => name !== 'write response')
      .toSorted()
  const errorsOf = (spans: CollectedSpan[]) =>
    spans.flatMap(({ name, exceptions }) => exceptions.map((error) => [name, error['exception.message']]))

  // Koa 2 never ends some of the broken answers, and each of them is waited for
  test('everything answers the same as without the SDK', async () => {
    const [withSdk, without] = await Promise.all([answersOf(traced), answersOf(plain)])
    expect(withSdk).toEqual(without)
    expect(traced.logs).not.toContain('[vittas]')
  }, 30_000)

  test.concurrent.each([
    ['/orders/7', '/orders/:id', 'getOrder'],
    ['/orders/new', '/orders/new', 'GET /orders/new'],
    ['/users/5', '/users/:user', 'getUser'],
    ['/users', '/users', 'GET /users'],
    ['/api/v1/5', '/api/v1/:user', 'getUser'],
    ['/joined/3', '/joined/:id', 'getJoined'],
  ])('%s has the route %s and the handler %s, wherever its router is', async (path, route, handler) => {
    const spans = await traceOf('routers', path)
    expect(requestOf(spans).attributes['http.route']).toBe(route)
    expect(spans.filter(({ layer }) => layer === 'handler').map(({ name }) => name)).toEqual([handler])
  })

  test.concurrent.if(router === '@koa/router')('an exclusive router has the route that answers', async () => {
    const spans = await traceOf('routers', '/exclusive/special')
    expect(requestOf(spans).attributes['http.route']).toBe('/exclusive/special')
  })

  test.concurrent('a guard of a router that rejects a request keeps the route behind it', async () => {
    const spans = await traceOf('routers', '/orders/7', { deny: '1' })
    expect(requestOf(spans).attributes['http.route']).toBe('/orders/:id')
    expect(namesOf(spans)).toEqual(['GET /orders/:id', 'guardOrders'])
  })

  test.concurrent.each([
    ['mounted', '/api/orders/7', '/api/orders/:id'],
    ['joined', '/orders/7', '/orders/:id'],
  ])('a guard in what is %s keeps the route behind it', async (app, path, route) => {
    // Only a request that gets there tells which router is inside
    await traceOf(app, path)
    const spans = await traceOf(app, path, { deny: '1' })
    expect(requestOf(spans).attributes['http.route']).toBe(route)
    expect(spans.filter(({ layer }) => layer === 'handler')).toEqual([])
  })

  test.concurrent(
    'a guard in front of a mounted router keeps the route once a request got there',
    async () => {
      await traceOf('guard in front', '/api/orders/7')
      const spans = await traceOf('guard in front', '/api/orders/7', { deny: '1' })
      expect(requestOf(spans).attributes['http.route']).toBe('/api/orders/:id')
    },
  )

  test.concurrent('an app that gives itself another list of functions still has steps', async () => {
    expect(namesOf(await traceOf('another list', '/'))).toEqual(['GET', 'answer', 'around'])
  })

  test.concurrent('functions keep their names next to the OpenTelemetry of the app', async () => {
    const spans = await traceOf('instrumented', '/orders')
    const functions = spans.filter(({ layer }) => layer === 'guard' || layer === 'handler')
    expect(functions.map(({ layer, name }) => [layer, name])).toEqual([
      ['guard', 'requireUser'],
      ['handler', 'listOrders'],
    ])
  })

  test.concurrent('a handler that a library has made is called after its route', async () => {
    const spans = await traceOf('made functions', '/converted')
    expect(namesOf(spans)).toEqual(['GET /converted', 'GET /converted'])
  })

  test.concurrent('a function that checks the input is not called a body parser', async () => {
    const spans = await traceOf('made functions', '/checked')
    expect(spans.find(({ name }) => name === 'validateOrder')).toMatchObject({
      layer: 'pipe',
      native: 'middleware',
    })
  })

  test.concurrent('functions that are joined into one are middleware and not a second handler', async () => {
    const spans = await traceOf('joined', '/orders/7')
    expect(spans.filter(({ layer }) => layer === 'handler').map(({ name }) => name)).toEqual(['getOrder'])
  })

  test.concurrent.each([
    ['languages', '/en/users/7', '/users/:id'],
    ['goes on', '/orders/7', '/orders/:id'],
  ])('%s %s has the route %s', async (app, path, route) => {
    expect(requestOf(await traceOf(app, path)).attributes['http.route']).toBe(route)
  })

  test.concurrent('routes that replace others have steps', async () => {
    await traceOf('goes on', '/replace')
    expect((await traceOf('goes on', '/other')).map(({ name }) => name)).toContain('second')
  })

  test.concurrent.if(router === '@koa/router')('a guard keeps the most specific route', async () => {
    const spans = await traceOf('most specific', '/orders/new', { deny: '1' })
    expect(requestOf(spans).attributes['http.route']).toBe('/orders/new')
  })

  test.concurrent('an error of Koa itself is there next to the one of a function', async () => {
    const spans = await traceOf('tries again', '/')
    expect(Object.fromEntries(errorsOf(spans))).toEqual({
      'retry after next()': 'next() called multiple times',
      find: 'No order',
    })
  })

  test.concurrent('an app that is wrapped twice, or only inside another, has each step once', async () => {
    const [twice, inside] = await Promise.all([traceOf('twice', '/twice/1'), traceOf('inside', '/reports')])
    expect(namesOf(twice)).toEqual(['GET /twice/:id', 'around', 'once'])
    expect(namesOf(inside)).toEqual(['GET', 'getReport'])
  })

  test.concurrent.if(koa === 'koa-2')('an old generator function has a step with its name', async () => {
    const spans = await traceOf('generator', '/')
    expect(spans.map(({ name }) => name)).toContain('old')
  })

  test.concurrent.each([
    ['next', '/twice', 'next() called multiple times', 'outer after next()'],
    ['answers errors', '/twice', 'next() called multiple times', 'twice after next()'],
    ['answers errors', '/fails', 'No order', 'fails'],
    ['throws', '/direct', 'Straight to Koa', 'GET'],
    ['throws', '/text', 'text', 'handler'],
    ['own onerror', '/circle', expect.stringMatching(/circular|cyclic/), 'write response'],
    ['bodies', '/broken-stream', 'The stream broke', 'write response'],
  ])('%s %s is a failed request with one error, %p', async (app, path, message, step) => {
    const spans = await traceOf(app, path)
    expect(errorsOf(spans)).toEqual([[step, message]])
    expect(requestOf(spans).failed).toBe(true)
  })

  /** The trace of a request whose caller leaves when the answer has started */
  async function traceOfLeaving(app: string, path: string) {
    const traceId = crypto.randomUUID().replaceAll('-', '')
    const caller = connect(Number(new URL(traced.url).port), 'localhost')
    caller.on('error', () => {})
    const headers = ['Host: a', `app: ${app}`, `traceparent: 00-${traceId}-00f067aa0ba902b7-01`]
    caller.write([`GET ${path} HTTP/1.1`, ...headers, '', ''].join('\r\n'))
    await new Promise((resolve) => caller.once('data', resolve))
    caller.resetAndDestroy()
    // The function can notice it later than the request
    await traced.collector.waitFor((all) =>
      all.filter((span) => span.traceId === traceId && span.layer === 'handler'),
    )
    return spansOf(traceId)
  }

  test.concurrent.each([
    ['bodies', '/endless'],
    ['leaves', '/pipeline'],
    ['leaves', '/aborted'],
  ])('a caller that leaves %s %s is no failure', async (app, path) => {
    const spans = await traceOfLeaving(app, path)
    expect(spans.filter(({ failed }) => failed)).toEqual([])
    expect(errorsOf(spans)).toEqual([])
  })

  test.concurrent('an error of the app after the caller has left is still one', async () => {
    expect(errorsOf(await traceOfLeaving('leaves', '/database'))).toEqual([['work', 'The database is gone']])
  })
})

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { TracedApp } from '@vittas/testing/traced-app'
import { buildApp, functionsOf, launchBuiltApp, launchDevApp } from './launch'

const signedIn = { headers: { authorization: 'Bearer ok' } }

type Spans = Awaited<ReturnType<TracedApp['request']>>['spans']

const requestOf = (spans: Spans) => spans.find((span) => span.kind === 'server')!
const stepOf = (spans: Spans, name: string) => spans.find((span) => span.name === name)!
const failedIn = (spans: Spans) => spans.filter((span) => span.failed).map((span) => span.name)
const recordedIn = (spans: Spans) =>
  spans.flatMap(({ name, exceptions }) =>
    exceptions.map((exception) => [name, exception['exception.message']] as const),
  )

/** These are only sent when they take 1 ms or longer, which they do now and then on a busy machine */
const BY_CHANCE = /^(?:validate input|request middleware|(?!readSession\b).+ after next\(\))$/

const steps = (outline: string[]) => outline.filter((line) => !BY_CHANCE.test(line.replace(/^ *\w+ /, '')))

beforeAll(buildApp)

describe.each(['bun', 'node'] as const)('a TanStack Start app that was built, on %s', (runtime) => {
  let app: TracedApp
  let functions: Awaited<ReturnType<typeof functionsOf>>
  beforeAll(async () => {
    app = await launchBuiltApp(runtime)
    functions = await functionsOf(app)
  })
  afterAll(() => app[Symbol.asyncDispose]())

  test.concurrent('a page shows its middleware, loader, the functions it calls and the drawing', async () => {
    const { outline, spans } = await app.request('/orders/7')
    expect(steps(outline)).toEqual([
      'request GET /orders/$orderId',
      '  middleware readSession',
      '  handler loader /orders/$orderId',
      '    middleware measure',
      '    guard checkAccess',
      '    provider getOrder',
      '      provider orders.find',
      '  handler page /orders/$orderId',
      '  middleware readSession after next()',
    ])
    expect(requestOf(spans).resource['fw.name']).toBe('tanstack-start')
    expect(requestOf(spans).attributes).toMatchObject({
      'http.request.method': 'GET',
      'http.route': '/orders/$orderId',
      'http.response.status_code': '200',
      'url.path': '/orders/:id',
    })
    expect(stepOf(spans, 'getOrder').attributes['fw.module']).toBe('src/server/orders.ts')
  })

  test.concurrent('a server function that the browser calls is the handler, under its own name', async () => {
    const { outline } = await app.request(...functions.post('payOrder', { id: 7 }))
    expect(steps(outline)).toEqual([
      'request POST /_serverFn/server/orders/payOrder',
      '  middleware readSession',
      '  middleware measure',
      '  handler payOrder',
      '    middleware measure',
      '    guard checkAccess',
      '    provider getOrder',
      '      provider orders.find',
      '  middleware readSession after next()',
    ])
    const paid = app.collector.logs.find((log) => log.message === 'paid 7')
    expect(app.collector.spans.find((span) => span.id === paid?.spanId)?.name).toBe('payOrder')
  })

  test.concurrent('a server route shows its middleware, and the page behind it', async () => {
    const [known, stranger, both, any] = await Promise.all([
      app.request('/api/orders/7', signedIn),
      app.request('/api/orders/7'),
      app.request('/both'),
      app.request('/api/cases/status', { method: 'PATCH' }),
    ])
    expect(steps(known.outline)).toEqual([
      'request GET /api/orders/$orderId',
      '  middleware readSession',
      '  guard requireUser',
      '  handler GET /api/orders/$orderId',
      '    provider orders.find',
      '  middleware readSession after next()',
    ])
    expect(stranger.status).toBe(401)
    expect(steps(stranger.outline).slice(0, 3)).toEqual(steps(known.outline).slice(0, 3))
    expect(stranger.outline).not.toContain('  handler GET /api/orders/$orderId')
    expect(both.outline).toContain('  handler GET /both')
    expect(both.outline).toContain('  handler page /both')
    expect(any.outline).toContain('  handler ANY /api/cases/$name')
  })

  test.concurrent('an error is recorded once, where it happened, with its place in the source', async () => {
    const { status, spans } = await app.request('/orders/500')
    expect(status).toBe(500)
    expect(recordedIn(spans)).toEqual([['getOrder', 'The order table is locked']])
    expect(failedIn(spans)).toEqual(
      expect.arrayContaining(['getOrder', 'loader /orders/$orderId', 'GET /orders/$orderId']),
    )
    const [exception] = stepOf(spans, 'getOrder').exceptions
    expect(exception!['exception.stacktrace']!.split('\n')[1]).toMatch(/\bsrc\/server\/orders\.ts:27:\d+/)
  })

  test.concurrent('a redirect, a missing page and a refusal are answers and not failures', async () => {
    const answers = await Promise.all([
      app.request('/orders/301', { redirect: 'manual' }),
      app.request('/orders/404'),
      app.request('/account', { redirect: 'manual' }),
      app.request('/api/cases/thrown'),
      app.request('/nope'),
      app.request(...functions.get('getOrder', { id: 404 })),
      app.request(...functions.get('setsStatus')),
      app.request(...functions.get('isRefused')),
    ])
    expect(answers.map(({ status }) => status)).toEqual([307, 404, 307, 409, 404, 200, 404, 403])
    for (const { spans } of answers) {
      expect(failedIn(spans)).toEqual([])
      expect(recordedIn(spans)).toEqual([])
    }
    const [redirected, missing, guarded, , unknown, , , refused] = answers
    expect(stepOf(redirected.spans, 'getOrder').attributes['error.type']).toBe('307')
    expect(stepOf(missing.spans, 'getOrder').attributes['error.type']).toBe('404')
    expect(guarded.outline).toContain('  guard beforeLoad /_authed')
    expect(unknown.outline[0]).toBe('request GET')
    expect(refused.outline).toContain('  guard requireAdmin')
  })

  test.concurrent('a call fails when its caller gets an error, although the status is 200', async () => {
    const [failed, text, nothing, caught] = await Promise.all([
      app.request(...functions.get('getOrder', { id: 500 })),
      app.request(...functions.get('throwsText')),
      app.request(...functions.get('throwsNothing')),
      app.request(...functions.get('catches')),
    ])
    for (const { status, spans } of [failed, text, nothing]) {
      expect(status).toBe(200)
      expect(requestOf(spans).failed).toBe(true)
      expect(recordedIn(spans)).toHaveLength(1)
    }
    expect(requestOf(failed.spans).statusMessage).toBe('The order table is locked')
    // The function that was called answered the error of another one itself
    expect(failedIn(caught.spans)).toEqual(['getOrder'])
  })

  test.concurrent('work that nobody waits for does not decide whether the call failed', async () => {
    const [fine, failed] = await Promise.all([
      app.request(...functions.get('succeedsAlone')),
      app.request(...functions.get('failsAlone')),
    ])
    expect(requestOf(fine.spans).failed).toBe(false)
    expect(requestOf(failed.spans).statusMessage).toBe('The real failure')
  })

  test.concurrent('a caller who leaves before the answer is no failure', async () => {
    const traceId = crypto.randomUUID().replaceAll('-', '')
    const headers = { traceparent: `00-${traceId}-00f067aa0ba902b7-01` }
    const signal = AbortSignal.timeout(500)
    await fetch(`${app.url}/api/cases/slow`, { headers, signal }).catch(() => {})
    const [request] = await app.collector.waitFor((spans) =>
      spans.filter((span) => span.traceId === traceId && span.kind === 'server'),
    )
    expect(request!.failed).toBe(false)
    expect(request!.attributes['http.response.status_code']).toBeUndefined()
  })

  test.concurrent('middleware that tries again and succeeds makes the call a success', async () => {
    const { spans } = await app.request(...functions.get('isRecovered'))
    expect(requestOf(spans).failed).toBe(false)
    expect(failedIn(spans)).toEqual(['isRecovered'])
  })

  test.concurrent('a page that fails while it is sent is a failure, although the status is 200', async () => {
    const [good, bad] = await Promise.all([app.request('/stream'), app.request('/stream?broken=true')])
    expect(failedIn(good.spans)).toEqual([])
    expect(bad.status).toBe(200)
    expect(recordedIn(bad.spans)).toEqual([['page /stream', 'This part cannot be drawn']])
    expect(failedIn(bad.spans)).toContain('GET /stream')
    // The page loads this while it is sent, long after Start has answered
    expect(good.body).toContain('Total ')
    expect(requestOf(good.spans).durationMs).toBeGreaterThanOrEqual(29)
    expect(good.outline).toContain('    provider orders.find')
  })

  test.concurrent('a page that its reader leaves is over, and that is no failure', async () => {
    const traceId = crypto.randomUUID().replaceAll('-', '')
    const response = await fetch(`${app.url}/stream`, {
      headers: { traceparent: `00-${traceId}-00f067aa0ba902b7-01` },
    })
    await response.body!.cancel()
    const [request] = await app.collector.waitFor((spans) =>
      spans.filter((span) => span.traceId === traceId && span.kind === 'server'),
    )
    expect(request!.failed).toBe(false)
  })

  test.concurrent(
    'input that a validator refuses is no failure, and says which field was wrong',
    async () => {
      const wrong = { id: 'secret-input', amount: 'secret-input' }
      const names = ['getOrder', 'checksInMiddleware', 'parsesItself', 'quotesInput']
      const answers = await Promise.all(names.map((name) => app.request(...functions.get(name, wrong))))
      for (const { status, spans } of answers) {
        expect(status).toBe(200)
        expect(failedIn(spans)).toEqual([])
        expect(recordedIn(spans)).toEqual([])
        expect(Bun.inspect(spans)).not.toContain('secret-input')
      }
      expect(answers.map(({ spans }) => stepOf(spans, 'validate input').attributes['fw.invalid'])).toEqual([
        'id: Expected number',
        'amount: Expected number',
        'amount: Expected number',
        undefined,
      ])
    },
  )

  test.concurrent(
    'wrong input that the app made itself is a failure, and so is a validator that breaks',
    async () => {
      const [loaded, asked, broken] = await Promise.all([
        app.request('/orders/5000'),
        app.request(...functions.get('asksWrongly')),
        app.request(...functions.get('breaksWhileChecking')),
      ])
      for (const { spans } of [loaded, asked, broken]) expect(requestOf(spans).failed).toBe(true)
      expect(recordedIn(loaded.spans)).toEqual([['validate input', 'Invalid input at id: too_big']])
      expect(recordedIn(asked.spans)).toEqual([['validate input', 'Invalid input at id: too_big']])
      expect(recordedIn(broken.spans)).toEqual([['validate input', 'The list of countries is gone']])
    },
  )

  test.concurrent('a call that never reaches a function has its reason on the request', async () => {
    const { status, spans } = await app.request('/_serverFn/unknown', functions.get('getOrder')[1])
    expect(status).toBe(500)
    expect(recordedIn(spans)).toHaveLength(1)
    expect(recordedIn(spans)[0]).toEqual(['GET', expect.stringContaining('Server function info not found')])
  })

  test.concurrent('many requests at the same time keep their steps apart', async () => {
    const answers = await Promise.all(Array.from({ length: 20 }, (_, id) => app.request(`/orders/${id}`)))
    for (const { outline, spans } of answers) {
      expect(steps(outline)).toHaveLength(9)
      for (const { name, durationMs } of spans)
        if (BY_CHANCE.test(name)) expect(durationMs).toBeGreaterThan(0.99)
    }
  })

  test.concurrent('files that the build made are not requests of the app', async () => {
    const { body } = await app.request('/')
    const [, file] = /(\/assets\/[^"]+\.js)/.exec(body)!
    expect((await fetch(app.url + file!)).status).toBe(200)
    // Data goes out in order, so a request after it would bring it along
    await app.request('/')
    expect(app.collector.spans.filter((span) => span.attributes['url.path']?.startsWith('/assets'))).toEqual(
      [],
    )
  })
})

describe.each(['bun', 'node'] as const)('a TanStack Start app with `vite dev`, on %s', (runtime) => {
  test.concurrent('has the same steps, and none for the files that Vite answers', async () => {
    await using app = await launchDevApp(runtime)
    for (const file of ['/@vite/client', '/src/router.tsx'])
      expect((await fetch(app.url + file)).status).toBe(200)
    const { outline } = await app.request('/orders/7')
    expect(steps(outline)).toEqual([
      'request GET /orders/$orderId',
      '  middleware readSession',
      '  handler loader /orders/$orderId',
      '    middleware measure',
      '    guard checkAccess',
      '    provider getOrder',
      '      provider orders.find',
      '  handler page /orders/$orderId',
      '  middleware readSession after next()',
    ])
    const { spans } = await app.request('/orders/500')
    const [exception] = stepOf(spans, 'getOrder').exceptions
    expect(exception!['exception.stacktrace']).toContain('src/server/orders.ts')
    expect(app.collector.spans.filter((span) => span.kind === 'server')).toHaveLength(2)
  })
})

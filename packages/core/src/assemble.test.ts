import { describe, expect, test } from 'bun:test'
import { assembleTrace } from './assemble'
import type { RawException, Span } from './span'

const span = (spanId: string, parentSpanId: string | null, patch: Partial<Span> = {}): Span => ({
  traceId: 't1',
  spanId,
  parentSpanId,
  hasRemoteParent: false,
  instance: '',
  name: spanId,
  kind: 'internal',
  startMs: 1000,
  durationMs: 10,
  service: 'api',
  serviceVersion: '1.0.0',
  environment: 'default',
  framework: 'express',
  layer: 'provider',
  native: '',
  failed: false,
  statusMessage: '',
  attributes: {},
  exceptions: [],
  ...patch,
})

const thrown = (type: string, message: string, stacktrace = ''): RawException => ({
  type,
  message,
  stacktrace,
  process: { host: 'api-1', runtime: 'node 22.15.0', uptimeMs: 5000 },
})

const request = (spanId: string, parentSpanId: string | null, patch: Partial<Span> = {}) =>
  span(spanId, parentSpanId, {
    kind: 'server',
    layer: 'request',
    attributes: { 'http.request.method': 'GET', 'http.route': '/orders', 'http.response.status_code': '200' },
    ...patch,
  })

describe('assembleTrace', () => {
  test('a request knows how big its body and its answer were, and an empty one is not an unknown one', () => {
    const sized = (attributes: Record<string, string>) => {
      const [found] = assembleTrace([request('root', null, { attributes })]).requests
      return [found?.requestBytes, found?.responseBytes]
    }
    expect(sized({ 'http.request.body.size': '0', 'http.response.body.size': '2048' })).toEqual([0, 2048])
    expect(sized({ 'http.request.body.size': '-1', 'http.response.body.size': 'many' })).toEqual([null, null])
    expect(sized({})).toEqual([null, null])
  })

  test('the time of every layer adds up to the time of the request', () => {
    const { requests } = assembleTrace([
      request('root', null, { startMs: 0, durationMs: 100 }),
      span('handler', 'root', { layer: 'handler', startMs: 10, durationMs: 80 }),
      span('db', 'handler', { layer: 'db', startMs: 20, durationMs: 50 }),
    ])
    expect(requests).toHaveLength(1)
    expect(requests[0]?.layers).toEqual({ request: 20, handler: 30, db: 50 })
  })

  test('work after the answer does not count as time that the caller waited', () => {
    const { requests, spans } = assembleTrace([
      request('root', null, { startMs: 0, durationMs: 100 }),
      span('handler', 'root', { layer: 'handler', startMs: 10, durationMs: 80 }),
      span('stream', 'root', { layer: 'handler', startMs: 95, durationMs: 60_000 }),
      span('query of the stream', 'stream', { layer: 'db', startMs: 5000, durationMs: 40 }),
      span('hook after the answer', 'root', { layer: 'middleware', startMs: 101, durationMs: 30 }),
    ])
    expect(requests[0]?.layers).toEqual({ request: 15, handler: 85, db: 0, middleware: 0 })
    expect(spans.find((s) => s.spanId === 'stream')?.selfMs).toBe(59_960)
  })

  describe('an open-ended answer', () => {
    const sse = (attributes: Record<string, string>) => ({
      'http.request.method': 'GET',
      'http.route': '/events',
      'http.response.status_code': '200',
      ...attributes,
    })
    const stream = (spanId: string, parentSpanId: string | null, answeredMs: number, patch = {}) =>
      request(spanId, parentSpanId, {
        startMs: 0,
        durationMs: 295_000,
        attributes: sse({ 'fw.answered_ms': `${answeredMs}` }),
        ...patch,
      })

    test('took until it began, and the rest is how long it stayed open', () => {
      const { requests, spans } = assembleTrace([
        stream('root', null, 40),
        span('guard', 'root', { layer: 'guard', startMs: 2, durationMs: 8 }),
        span('handler', 'root', { layer: 'handler', startMs: 10, durationMs: 294_990 }),
        span('first query', 'handler', { layer: 'db', startMs: 15, durationMs: 20 }),
        span('a query for a later event', 'handler', { layer: 'db', startMs: 90_000, durationMs: 700 }),
      ])
      expect(requests[0]).toMatchObject({ durationMs: 40, streamMs: 294_960 })
      expect(requests[0]?.layers).toEqual({ request: 2, guard: 8, handler: 10, db: 20 })
      expect(spans[0]).toMatchObject({ durationMs: 295_000 })
    })

    test('that breaks after it began is still a failure', () => {
      const { requests, exceptions } = assembleTrace([
        stream('root', null, 40, { failed: true }),
        span('feed', 'root', {
          startMs: 50,
          durationMs: 90_000,
          failed: true,
          exceptions: [thrown('Error', 'The feed is gone')],
        }),
      ])
      expect(requests[0]).toMatchObject({ failed: true, durationMs: 40 })
      expect(exceptions).toHaveLength(1)
    })

    test('that one service passes on from another counts in both until the caller had it', () => {
      const { requests } = assembleTrace([
        stream('gateway', null, 50, { service: 'gateway' }),
        span('call', 'gateway', {
          service: 'gateway',
          kind: 'client',
          layer: 'external',
          startMs: 10,
          durationMs: 294_990,
        }),
        stream('feed', 'call', 30, { service: 'feed', startMs: 90_000, durationMs: 294_980 }),
        span('query', 'feed', { service: 'feed', layer: 'db', startMs: 90_005, durationMs: 20 }),
      ])
      const [gateway, feed] = requests
      expect(gateway?.layers).toEqual({ request: 25, external: 5, db: 20 })
      expect(feed?.layers).toEqual({ request: 10, db: 20 })
    })

    test('without a word on when it began counts as answered at once, such as with plain OpenTelemetry', () => {
      const timesOf = (attributes: Record<string, string>) => {
        const [found] = assembleTrace([request('root', null, { durationMs: 900, attributes })]).requests
        return [found?.durationMs, found?.streamMs]
      }
      const type = 'http.response.header.content-type'
      expect(timesOf(sse({ 'http.response.status_code': '101' }))).toEqual([0, 900])
      expect(timesOf(sse({ [type]: '["text/event-stream; charset=utf-8"]' }))).toEqual([0, 900])
      expect(timesOf(sse({ [type]: '["application/json"]' }))).toEqual([900, null])
      expect(timesOf(sse({}))).toEqual([900, null])
    })

    test('began within the request, whatever the app says', () => {
      const answered = (ms: string) =>
        assembleTrace([request('root', null, { durationMs: 900, attributes: sse({ 'fw.answered_ms': ms }) })])
          .requests[0]
      expect(answered('5000')).toMatchObject({ durationMs: 900, streamMs: 0 })
      expect(answered('0')).toMatchObject({ durationMs: 0, streamMs: 900 })
      for (const wrong of ['', '-1', 'soon', 'NaN'])
        expect(answered(wrong)).toMatchObject({ durationMs: 900, streamMs: null })
    })
  })

  test('a service that goes on after the call to it ended does not add time to its caller', () => {
    const { requests } = assembleTrace([
      request('gateway', null, { service: 'gateway', startMs: 0, durationMs: 100 }),
      span('call', 'gateway', {
        service: 'gateway',
        kind: 'client',
        layer: 'external',
        startMs: 10,
        durationMs: 30,
      }),
      request('orders', 'call', { service: 'orders', startMs: 90_000, durationMs: 500 }),
    ])
    expect(requests[0]?.layers).toEqual({ request: 100, external: 0 })
    expect(requests[1]?.layers).toEqual({ request: 500 })
  })

  test('a request gets its framework from other spans of the same service, not of another service', () => {
    const { requests } = assembleTrace([
      request('gateway', null, { service: 'gateway', framework: '' }),
      span('middleware', 'gateway', { service: 'gateway', framework: 'express' }),
      request('orders', 'middleware', { service: 'orders', framework: '' }),
    ])
    expect(requests.map((r) => r.entry.framework)).toEqual(['express', ''])
  })

  test('queries that run at the same time are not subtracted twice from the self time of the parent', () => {
    const { spans } = assembleTrace([
      request('root', null, { startMs: 0, durationMs: 100 }),
      span('a', 'root', { layer: 'db', startMs: 10, durationMs: 40 }),
      span('b', 'root', { layer: 'db', startMs: 20, durationMs: 40 }),
    ])
    expect(spans.find((s) => s.spanId === 'root')?.selfMs).toBe(50)
  })

  test('every span knows the request it worked for, and a span outside of any request has none', () => {
    const { spans } = assembleTrace([
      span('startup', null, { kind: 'client', layer: 'db' }),
      request('gateway', 'startup', { service: 'gateway' }),
      span('call', 'gateway', { service: 'gateway', kind: 'client', layer: 'external' }),
      request('orders', 'call', { attributes: { 'http.request.method': 'POST', 'http.route': '/pay' } }),
      span('db', 'orders', { layer: 'db' }),
    ])
    const paths = spans.map(({ spanId, route }) => [spanId, route?.path ?? null])
    expect(Object.fromEntries(paths)).toEqual({
      startup: null,
      gateway: '/orders',
      call: '/orders',
      orders: '/pay',
      db: '/pay',
    })
  })

  test('a trace across services gives one request per service, even when clocks differ', () => {
    const { requests } = assembleTrace([
      request('gateway', null, { service: 'gateway', startMs: 0, durationMs: 100 }),
      span('call', 'gateway', {
        service: 'gateway',
        kind: 'client',
        layer: 'external',
        startMs: 10,
        durationMs: 80,
      }),
      request('orders', 'call', { service: 'orders', startMs: 90_000, durationMs: 60 }),
    ])
    const [gateway, orders] = requests
    expect(gateway).toMatchObject({ isRoot: true, layers: { request: 80, external: 20 } })
    expect(gateway?.serviceLayers).toEqual({ request: 20, external: 20 })
    expect(orders).toMatchObject({ isRoot: false, layers: { request: 60 } })
  })

  test('two copies of one service that call each other have clocks of their own', () => {
    const copy = (instance: string, patch: Partial<Span>) => ({ instance, ...patch })
    const layersWith = (ahead: number) =>
      assembleTrace([
        request('first', null, copy('api-1', { startMs: 0, durationMs: 100 })),
        span('call', 'first', copy('api-1', { layer: 'external', startMs: 1, durationMs: 98 })),
        request('second', 'call', copy('api-2', { startMs: 2 + ahead, durationMs: 96 })),
      ]).requests[0]?.layers
    for (const ahead of [0, 20, -20, 2_000, -2_000])
      expect(layersWith(ahead)).toEqual({ request: 98, external: 2 })
  })

  test('the time that it took to queue a job counts, also when the job is there', () => {
    const { requests } = assembleTrace([
      request('checkout', null, { startMs: 0, durationMs: 20 }),
      span('add', 'checkout', { kind: 'producer', layer: 'external', startMs: 5, durationMs: 5 }),
      span('mail', 'add', { service: 'mailer', kind: 'consumer', layer: 'job', durationMs: 100 }),
    ])
    expect(requests[0]?.layers).toEqual({ request: 15, external: 5 })
  })

  test('a job that a request put in a queue counts on its own, and its time and failure do not reach the request', () => {
    const declined = thrown('Error', 'Card declined')
    const { requests } = assembleTrace([
      request('checkout', null, { startMs: 0, durationMs: 20 }),
      span('add', 'checkout', { kind: 'producer', layer: 'external', startMs: 5, durationMs: 5 }),
      span('charge', 'add', {
        kind: 'consumer',
        layer: 'job',
        startMs: 30,
        durationMs: 100,
        failed: true,
        exceptions: [declined],
      }),
    ])
    const [checkout, charge] = requests
    expect(checkout).toMatchObject({ isRoot: true, failed: false, layers: { request: 15, external: 5 } })
    expect(charge).toMatchObject({ isRoot: true, failed: true, layers: { job: 100 } })
    expect(charge?.fingerprint).toBeString()
  })

  test('a job that another job queued counts on its own', () => {
    const job = (spanId: string, parentSpanId: string | null, patch: Partial<Span> = {}) =>
      span(spanId, parentSpanId, { kind: 'consumer', layer: 'job', hasRemoteParent: true, ...patch })
    const { requests } = assembleTrace([
      job('first', null),
      job('next', 'first', { startMs: 1020, failed: true }),
      job('last', 'next', { startMs: 1040 }),
    ])
    expect(requests.map(({ entry, failed }) => [entry.spanId, failed])).toEqual([
      ['first', false],
      ['next', true],
      ['last', false],
    ])
  })

  test('work that two libraries measure, one inside the other, counts once', () => {
    const inside = { startMs: 1002, durationMs: 5 }
    const { requests } = assembleTrace([
      request('request', null, { hasRemoteParent: true }),
      request('of the app', 'request', inside),
      // A framework that passes the request on to itself reads the trace from its headers once more
      request('passed on', 'request', { ...inside, hasRemoteParent: true }),
      span('job', null, { kind: 'consumer', layer: 'job', hasRemoteParent: true }),
      span('job of the app', 'job', { kind: 'consumer', ...inside }),
    ])
    expect(requests.map(({ entry }) => entry.spanId)).toEqual(['request', 'job'])
  })

  test('a message that the sender waits for is part of the request, like a call to another service', () => {
    const { requests } = assembleTrace([
      request('checkout', null, { startMs: 0, durationMs: 100 }),
      span('send', 'checkout', { kind: 'client', layer: 'external', startMs: 10, durationMs: 80 }),
      span('stock.reserve', 'send', { kind: 'server', layer: 'job', startMs: 20, durationMs: 60 }),
    ])
    expect(requests[0]?.layers).toEqual({ request: 20, external: 20, job: 60 })
    expect(requests[1]).toMatchObject({ isRoot: false, route: { method: 'JOB', path: 'stock.reserve' } })
  })

  test('one exception passing through several layers counts once, at the innermost layer', () => {
    const boom = thrown('TypeError', 'x is undefined')
    const { exceptions, requests } = assembleTrace([
      request('root', null, { failed: true, exceptions: [boom] }),
      span('handler', 'root', { layer: 'handler', exceptions: [boom] }),
      span('provider', 'handler', { exceptions: [boom] }),
    ])
    expect(exceptions).toHaveLength(1)
    expect(exceptions[0]?.span.spanId).toBe('provider')
    expect(exceptions[0]?.route?.path).toBe('/orders')
    expect(requests[0]?.fingerprint).toBe(exceptions[0]!.fingerprint)
  })

  test('requests of one trace that fail in the same way each have an error of their own', () => {
    const refused = thrown('Error', 'connect ECONNREFUSED 10.0.0.5:5432')
    const tries = [1, 2, 3].flatMap((n) => [
      span(`call ${n}`, 'root', { layer: 'external', kind: 'client', exceptions: [refused] }),
      request(`stock ${n}`, `call ${n}`, { service: 'stock', failed: true, exceptions: [refused] }),
    ])
    const { requests, exceptions } = assembleTrace([
      request('root', null, { failed: true, exceptions: [refused] }),
      ...tries,
    ])
    expect(exceptions.map((exception) => exception.span.spanId)).toEqual(['stock 1', 'stock 2', 'stock 3'])
    expect(requests.map(({ fingerprint }) => fingerprint)).toEqual(Array(4).fill(exceptions[0]!.fingerprint))
  })

  test('jobs that one request queued and that fail in the same way are as many errors, and none of them is of the request', () => {
    const job = { name: 'send-email', kind: 'consumer', layer: 'job', failed: true } as const
    const jobs = [1, 2, 3].map((n) =>
      span(`job ${n}`, 'add', { ...job, exceptions: [thrown('Error', 'SMTP refused')] }),
    )
    const { requests, exceptions } = assembleTrace([
      request('root', null, { failed: true }),
      span('add', 'root', { layer: 'external', kind: 'producer' }),
      ...jobs,
    ])
    const { fingerprint } = exceptions[0]!
    expect(exceptions).toHaveLength(3)
    expect(requests.map((r) => r.fingerprint)).toEqual([null, fingerprint, fingerprint, fingerprint])
  })

  test('steps of one request that fail in the same way are one error', () => {
    const failing = (spanId: string) =>
      span(spanId, 'root', { layer: 'db', exceptions: [thrown('Error', 'deadlock detected')] })
    const { exceptions } = assembleTrace([request('root', null), failing('first try'), failing('second try')])
    expect(exceptions.map((exception) => exception.span.spanId)).toEqual(['first try'])
  })

  test('when the innermost layer is a library, the stack comes from an outer layer with app code', () => {
    const stacktrace = '23505: duplicate key value\n    at createOrder (/app/src/orders.ts:12:9)'
    const { exceptions } = assembleTrace([
      request('root', null, { failed: true }),
      span('service', 'root', { exceptions: [thrown('23505', 'duplicate key value', stacktrace)] }),
      span('insert', 'service', { layer: 'db', exceptions: [thrown('23505', 'duplicate key value')] }),
    ])
    expect(exceptions).toHaveLength(1)
    expect(exceptions[0]!.span.spanId).toBe('insert')
    expect(exceptions[0]!.stack).toMatchObject([{ fn: 'createOrder', inApp: true }])
  })

  test('a request that handles an exception and answers successfully is not a failure', () => {
    const { requests, exceptions } = assembleTrace([
      request('root', null),
      span('cache', 'root', { exceptions: [thrown('Error', 'cache miss')] }),
    ])
    expect(exceptions).toHaveLength(1)
    expect(requests[0]).toMatchObject({ failed: false, fingerprint: null })
  })

  test('an error that nothing caught is an error, but no request or job', () => {
    const { exceptions, requests } = assembleTrace([
      span('App process', null, {
        failed: true,
        attributes: { 'fw.uncaught': 'true' },
        exceptions: [thrown('Error', 'Lost the connection')],
      }),
    ])
    expect(requests).toBeEmpty()
    expect(exceptions).toMatchObject([
      {
        route: null,
        impact: 'uncaught',
        process: { host: 'api-1', runtime: 'node 22.15.0', uptimeMs: 5000 },
      },
    ])
  })

  describe('an error that nothing caught, in work that a request left behind', () => {
    const lost = thrown('Error', 'Lost the connection')
    const errorsBehind = (status: string) =>
      assembleTrace([
        request('root', null, {
          attributes: {
            'http.request.method': 'GET',
            'http.route': '/a',
            'http.response.status_code': status,
          },
        }),
        span('Stock.sync', 'root', { failed: true, exceptions: [lost] }),
        span('App process', 'Stock.sync', {
          failed: true,
          attributes: { 'fw.uncaught': 'true' },
          exceptions: [lost],
        }),
      ]).exceptions

    test('counts once, in the step that threw it', () =>
      expect(errorsBehind('200')).toMatchObject([
        { impact: 'uncaught', route: { path: '/a' }, span: { name: 'Stock.sync' } },
      ]))

    test('counts no matter how the request was answered', () =>
      expect(errorsBehind('404')).toMatchObject([{ impact: 'uncaught', route: { path: '/a' } }]))
  })

  test('a status that HTTP does not have is none, so the request is still stored', () => {
    const statusOf = (status: string) =>
      assembleTrace([request('root', null, { attributes: { 'http.response.status_code': status } })])
        .requests[0]?.statusCode
    expect(['204', '1e21', '70000', '0', 'OK'].map(statusOf)).toEqual([204, null, null, null, null])
  })

  describe('an exception behind a 4xx answer', () => {
    const missing = thrown('OrderMissing', 'No order 7')
    const answered = (status: string, patch: Partial<Span> = {}) =>
      request('root', null, {
        attributes: { 'http.request.method': 'GET', 'http.response.status_code': status },
        ...patch,
      })
    const find = span('orders.find', 'root', { failed: true, exceptions: [missing] })

    test('is not an error, because the app told the caller what is wrong', () => {
      const { exceptions, requests } = assembleTrace([answered('404'), find])
      expect(exceptions).toBeEmpty()
      expect(requests[0]).toMatchObject({ statusCode: 404, failed: false })
    })

    test('is an error as long as the request around it has not arrived, because its status is unknown', () => {
      expect(assembleTrace([find]).exceptions).toHaveLength(1)
    })

    test('is an error when the app marked that request as failed', () => {
      expect(assembleTrace([answered('422', { failed: true }), find]).exceptions).toHaveLength(1)
    })

    test('is an error of the service that answers 500 because of it', () => {
      const { exceptions } = assembleTrace([
        answered('500', { service: 'shop' }),
        span('GET', 'root', { service: 'shop', kind: 'client', exceptions: [missing] }),
        request('orders', 'GET', {
          attributes: { 'http.request.method': 'GET', 'http.response.status_code': '404' },
          exceptions: [missing],
        }),
      ])
      expect(exceptions.map((exception) => exception.span.service)).toEqual(['shop'])
    })
  })

  test('HTTP 5xx is a failure even when the span has no error status', () => {
    const attributes = { 'http.request.method': 'GET', 'http.response.status_code': '503' }
    expect(assembleTrace([request('root', null, { attributes })]).requests[0]?.failed).toBe(true)
  })

  test('a span sent twice counts once, and a span whose parent has not arrived does not disappear', () => {
    const { spans, requests } = assembleTrace([
      request('root', null),
      request('root', null),
      span('late', 'missing'),
    ])
    expect(spans.map((s) => s.spanId).sort()).toEqual(['late', 'root'])
    expect(requests).toHaveLength(1)
  })

  test('two services that call each other without an end are counted without holding up everyone else', () => {
    const calls = Array.from({ length: 5_000 }, (_, n) =>
      request(`${n}`, n === 0 ? null : `${n - 1}`, { service: n % 2 ? 'ping' : 'pong' }),
    )
    const start = performance.now()
    const { requests } = assembleTrace(calls as [Span])
    expect(requests).toHaveLength(5_000)
    expect(performance.now() - start).toBeLessThan(500)
  })

  test('spans that are their own parent, or the parent of each other, do not disappear', () => {
    const { spans, requests } = assembleTrace([
      request('alone', 'alone'),
      request('first', 'second'),
      span('second', 'first'),
    ])
    expect(spans.map(({ spanId }) => spanId).toSorted()).toEqual(['alone', 'first', 'second'])
    expect(requests).toHaveLength(2)
  })

  test('work from a queue is a JOB, and connecting to the database at startup is not a request', () => {
    const { requests } = assembleTrace([
      span('job', null, {
        kind: 'consumer',
        layer: 'job',
        attributes: { 'messaging.destination.name': 'send-receipt' },
      }),
      span('connect', null, { kind: 'client', layer: 'db' }),
    ])
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ statusCode: null, route: { method: 'JOB', path: 'send-receipt' } })
  })
})

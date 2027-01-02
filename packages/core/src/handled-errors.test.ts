import { describe, expect, test } from 'bun:test'
import { assembleTrace } from './assemble'
import type { RawException, Span } from './span'

const DRIVER = '    at TLSSocket.onConnectEnd (node:_tls_wrap:1730:19)'
const APP = '    at loadPrices (/app/src/prices.ts:12:9)'

const thrown = (message: string, { type = 'Error', frames = DRIVER } = {}): RawException => ({
  type,
  message,
  stacktrace: `${type}: ${message}\n${frames}`,
  process: { host: 'api-1', runtime: 'node 22.15.0', uptimeMs: 5000 },
})
const RESET = thrown('read ECONNRESET')

const span = (spanId: string, parentSpanId: string | null, patch: Partial<Span> = {}): Span => ({
  traceId: 't1',
  spanId,
  parentSpanId,
  hasRemoteParent: false,
  instance: '',
  name: spanId,
  kind: 'internal',
  startMs: 1000,
  durationMs: 50,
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

/** The first step that an error went through, which is where SDKs record it */
const broke = (spanId: string, parentSpanId: string | null, error: RawException, patch: Partial<Span> = {}) =>
  span(spanId, parentSpanId, {
    durationMs: 10,
    failed: true,
    statusMessage: error.message,
    exceptions: [error],
    ...patch,
  })

/** A step around the first one only says what it failed with */
const failedWith = ({ message }: RawException): Partial<Span> => ({ failed: true, statusMessage: message })

const answer = (status: number, patch: Partial<Span> = {}) =>
  span('request', null, {
    kind: 'server',
    layer: 'request',
    attributes: {
      'http.request.method': 'GET',
      'http.route': '/orders',
      'http.response.status_code': String(status),
    },
    failed: status >= 500,
    ...patch,
  })
const handler = (patch: Partial<Span> = {}) => span('handler', 'request', { layer: 'handler', ...patch })
const call = { kind: 'client', layer: 'external' } as const

const impactsIn = (...spans: [Span, ...Span[]]) =>
  Object.fromEntries(
    assembleTrace(spans).exceptions.map(({ type, message, impact }) => [
      type === 'Error' ? message : type,
      impact,
    ]),
  )
/** The error that made the first request fail */
function causeIn(...spans: [Span, ...Span[]]) {
  const { requests, exceptions } = assembleTrace(spans)
  return exceptions.find(({ fingerprint }) => fingerprint === requests[0]!.fingerprint)?.message
}

describe('an error is handled when its request was fine, such as', () => {
  test.each<[string, Span[]]>([
    [
      'a call that failed before the app used what it had in its cache',
      [broke('GET rates', 'handler', RESET, call)],
    ],
    [
      'a call that worked the second time',
      [
        broke('first', 'handler', RESET, call),
        span('second', 'handler', { ...call, startMs: 1020, durationMs: 5 }),
      ],
    ],
    ['a client that refreshes itself while a request runs', [broke('GET flags', 'request', RESET, call)]],
    [
      'an insert of something that was there already',
      [broke('insert', 'handler', thrown('duplicate key value', { type: '23505' }), { layer: 'db' })],
    ],
    [
      'a service that throws what the handler expects',
      [broke('Stock.reserve', 'handler', thrown('None left', { type: 'OutOfStock', frames: APP }))],
    ],
  ])('%s', (_, steps) =>
    expect(Object.values(impactsIn(answer(200), handler(), ...steps))).toEqual(['handled']),
  )
})

test('a query that failed behind a 409 is no error, because the app told the caller', () => {
  const taken = broke('insert', 'handler', thrown('duplicate key value'), { layer: 'db' })
  expect(assembleTrace([answer(409), handler(), taken]).exceptions).toBeEmpty()
})

describe('an error failed a request or a job', () => {
  test('when it went through the handler', () => {
    const boom = thrown('x is undefined', { frames: APP })
    expect(impactsIn(answer(500), broke('handler', 'request', boom))).toEqual({ [boom.message]: 'failed' })
    expect(
      impactsIn(
        answer(500, failedWith(boom)),
        handler(failedWith(boom)),
        broke('Cart.total', 'handler', boom),
      ),
    ).toEqual({ [boom.message]: 'failed' })
  })

  test('when the app caught it and answered with a failure itself', () =>
    expect(impactsIn(answer(503), handler(), broke('GET rates', 'handler', RESET, call))).toEqual({
      [RESET.message]: 'failed',
    }))

  test('when a handler passed it on without failing itself, as with next(error)', () =>
    expect(
      impactsIn(
        answer(500, { ...failedWith(RESET), exceptions: [RESET] }),
        handler(),
        broke('GET rates', 'handler', RESET, call),
      ),
    ).toEqual({ [RESET.message]: 'failed' }))

  test('when it was the last try of several', () =>
    expect(
      impactsIn(
        answer(500),
        handler(failedWith(RESET)),
        broke('first', 'handler', RESET, call),
        broke('second', 'handler', RESET, { ...call, startMs: 1030 }),
      ),
    ).toEqual({ [RESET.message]: 'failed' }))

  test('when a job threw it, also one that a request left behind in a queue', () => {
    const late = thrown('SMTP refused')
    const job = broke('send-email', 'add', late, { kind: 'consumer', layer: 'job' })
    expect(impactsIn(broke('nightly', null, late, { layer: 'job' }))).toEqual({ [late.message]: 'failed' })
    expect(impactsIn(answer(200), span('add', 'request', { kind: 'producer' }), job)).toEqual({
      [late.message]: 'failed',
    })
  })

  test('of the service that it happened in, although the service that called it went on', () =>
    expect(
      impactsIn(
        answer(200),
        handler(),
        span('GET stock', 'handler', { ...call, failed: true }),
        span('stock', 'GET stock', { ...failedWith(RESET), service: 'stock', kind: 'server' }),
        broke('select', 'stock', RESET, { service: 'stock', layer: 'db' }),
      ),
    ).toEqual({ [RESET.message]: 'failed' }))
})

describe('a request that failed because of another error', () => {
  const refused = thrown('Card refused', { frames: APP })
  const cache = broke('GET cart', 'handler', RESET, { ...call, durationMs: 2 })
  const payment = broke('Payments.charge', 'handler', refused, { startMs: 1010, durationMs: 40 })

  test('leaves the first one handled, and is counted for the one that failed it', () => {
    const spans = [
      answer(500, failedWith(refused)),
      handler(failedWith(refused)),
      // Deeper than the one that counts
      span('Carts.load', 'handler', { durationMs: 3 }),
      { ...cache, parentSpanId: 'Carts.load' },
      payment,
    ] as [Span, ...Span[]]
    expect(impactsIn(...spans)).toEqual({ [RESET.message]: 'handled', [refused.message]: 'failed' })
    expect(causeIn(...spans)).toBe(refused.message)
  })

  test('is told apart by the message of the steps around both', () => {
    const spans = [answer(500, failedWith(refused)), handler(failedWith(refused)), cache, payment] as const
    expect(impactsIn(...spans)).toEqual({ [RESET.message]: 'handled', [refused.message]: 'failed' })
    expect(causeIn(...spans)).toBe(refused.message)
  })

  test('also when the handler threw that one itself, some time later', () => {
    const spans = [answer(500), broke('handler', 'request', refused, { durationMs: 50 }), cache] as const
    expect(impactsIn(...spans)).toEqual({ [RESET.message]: 'handled', [refused.message]: 'failed' })
    expect(causeIn(...spans)).toBe(refused.message)
  })

  test('failed because of both when one was made from the other, and the first one is the cause', () => {
    const wrapped = thrown('Could not load the cart', { type: 'CartError', frames: APP })
    const spans = [
      answer(500, failedWith(wrapped)),
      handler(failedWith(wrapped)),
      broke('Carts.load', 'handler', wrapped, { durationMs: 2.4 }),
      { ...cache, parentSpanId: 'Carts.load' },
    ] as const
    expect(impactsIn(...spans)).toEqual({ [RESET.message]: 'failed', CartError: 'failed' })
    expect(causeIn(...spans)).toBe(RESET.message)
  })
})

describe('an error outside a request', () => {
  test('is in the background when a library ran into it by itself', () =>
    expect(impactsIn(broke('POST', null, RESET, call))).toEqual({ [RESET.message]: 'background' }))

  test('is unknown when code of the app is in its stack, because nobody can tell what it was for', () =>
    expect(impactsIn(broke('POST', null, thrown('read ECONNRESET', { frames: APP }), call))).toEqual({
      [RESET.message]: 'unknown',
    }))

  test('is uncaught when nothing caught it, although the request that started it was fine', () => {
    const late = broke('Audit.write', 'handler', RESET, { startMs: 1100 })
    const process = broke('App process', 'Audit.write', RESET, { attributes: { 'fw.uncaught': 'true' } })
    expect(impactsIn(answer(200), handler(), late, process)).toEqual({ [RESET.message]: 'uncaught' })
  })
})

test('an error is unknown as long as the step around it has not arrived', () =>
  expect(impactsIn(broke('GET rates', 'handler', RESET, call))).toEqual({ [RESET.message]: 'unknown' }))

test('steps far inside each other that all fail with an error of their own do not hold up everyone else', () => {
  const steps = Array.from({ length: 5000 }, (_, i) =>
    broke(`step ${i}`, i === 0 ? 'request' : `step ${i - 1}`, thrown(`Error ${i}`)),
  )
  const started = performance.now()
  const { exceptions } = assembleTrace([answer(500), ...steps])
  expect(exceptions.every(({ impact }) => impact === 'failed')).toBe(true)
  expect(performance.now() - started).toBeLessThan(2500)
})

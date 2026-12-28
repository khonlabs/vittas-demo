import { afterAll, describe, expect, test } from 'bun:test'
import { type Attributes, ROOT_CONTEXT, type Span, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api'
import { TracerProvider } from '@opentelemetry/sdk-trace'
import { FW } from '@vittas/semantics'
import { recordFailure } from '../src/failure'
import { CleaningProcessor } from '../src/processor'
import { recordSpans } from './recorder'

const recorder = recordSpans()
afterAll(recorder.stop)

/** The same span that OpenTelemetry instrumentation creates */
async function instrumented(library: string, attributes: Attributes, work = (_: Span) => {}) {
  const [span] = await recorder.inRequest(() => {
    const kind = 'url.path' in attributes ? SpanKind.SERVER : SpanKind.CLIENT
    const own = recorder.provider
      .getTracer(`@opentelemetry/instrumentation-${library}`)
      .startSpan('GET', { kind, attributes })
    work(own)
    own.end()
  })
  return span!
}

/** What an app or a library may write next to a span of its own */
const PERSONAL = {
  'order.id': 42,
  'shop.region': 'th',
  password: 'hunter2',
  'http.request.header.authorization': ['Bearer abc'],
  'client.address': '203.0.113.7',
  'user_agent.original': 'curl/8',
  'url.query': 'token=s3cret',
  'url.full': 'https://bank.test/pay/42?token=s3cret',
  'db.query.text': "select * from users where email = 'ada@example.com'",
}

/** What the app does when it calls another service */
async function callOut(url: string) {
  const { name, attributes } = await instrumented('http', { 'http.request.method': 'GET', 'url.full': url })
  return { name, url: attributes['url.full'] }
}

test('URLs of external services keep only their shape, without ids, keys or the query string', async () => {
  const secret = 'https://user:pass@api.test/bot12345:secret/people/ada@example.com/orders/42?key=secret'
  expect(await callOut(secret)).toEqual({
    name: 'GET api.test/:id/people/:id/orders/:id',
    url: 'https://api.test/:id/people/:id/orders/:id',
  })
})

test('a request through a proxy with two joined addresses neither breaks the app nor leaks', async () => {
  expect(await callOut('http://proxy:8080http://api.test/?key=secret')).toEqual({
    name: 'GET',
    url: undefined,
  })
})

test('the address of a request to the app does not say who or what it was about', async () => {
  const { attributes } = await instrumented('http', { 'url.path': '/reset-password/s3cr3t.reset.token' })
  expect(attributes['url.path']).toBe('/reset-password/:id')
})

test('a failed query of any library does not repeat the row that the database refused', async () => {
  const refused = 'invalid input syntax for type integer: "ada@example.com"'
  const { status, events } = await instrumented('mssql', { 'db.system.name': 'postgresql' }, (span) => {
    span.recordException(new Error(refused))
    span.setStatus({ code: SpanStatusCode.ERROR, message: refused })
  })
  const message = 'invalid input syntax for type integer: "?"'
  expect(status.message).toBe(message)
  expect(events[0]!.attributes!['exception.message']).toBe(message)
})

test('a span of the app itself keeps its name and values, without secrets and without what is known to be personal', async () => {
  const [span] = await recorder.inRequest(() =>
    recorder.provider
      .getTracer('my-shop')
      .startActiveSpan('charge the card', { attributes: PERSONAL }, (own) => {
        own.addEvent('refused', { reason: 'expired', password: 'hunter2' })
        own.recordException(new Error('GET /pay?token=s3cret failed'))
        own.end()
      }),
  )
  expect(span!.name).toBe('charge the card')
  expect(span!.attributes).toEqual({
    'order.id': 42,
    'shop.region': 'th',
    password: '[Redacted]',
    'url.full': 'https://bank.test/pay/:id',
    'db.query.text': 'select * from users where email = ?',
  })
  expect(span!.events[0]!.attributes).toEqual({ reason: 'expired', password: '[Redacted]' })
  expect(JSON.stringify(span!.events)).not.toMatch(/s3cret|hunter2/)
})

describe('a step that failed', () => {
  /** Ends steps of one trace. `sent` has the names of those that went out so far. */
  function trackSending() {
    const sent: string[] = []
    const processor = new CleaningProcessor({ add: ({ name }) => void sent.push(name) })
    const tracer = new TracerProvider({ spanProcessors: [processor] }).getTracer('test')
    const request = tracer.startSpan('request', { attributes: { [FW.layer]: 'request' } })
    const inRequest = trace.setSpan(ROOT_CONTEXT, request)
    const step = (name: string) => tracer.startSpan(name, {}, inRequest)
    const fail = (name: string) => {
      const failed = step(name)
      recordFailure(failed, new Error('no stock'))
      failed.end()
    }
    return { sent, request, step, fail }
  }

  test('goes out before the steps around it, once the request has its answer', () => {
    const { sent, request, step, fail } = trackSending()
    const around = step('around')
    fail('failed')
    around.end()
    expect(sent).toEqual([])
    request.end()
    expect(sent).toEqual(['failed', 'around', 'request'])
  })

  test('goes out within about a second when the request takes longer', async () => {
    const { sent, fail } = trackSending()
    fail('failed')
    await Bun.sleep(1_200)
    expect(sent).toEqual(['failed'])
  })

  test('does not wait together with thousands of others, because a loop that never pauses would fill the memory', () => {
    const { sent, fail } = trackSending()
    for (let row = 0; row < 5_000; row++) fail('failed')
    expect(sent.length).toBeGreaterThan(3_000)
  })
})

import { afterAll, expect, test } from 'bun:test'
import { type Attributes, type Span, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api'
import { recordSpans } from './recorder'

const recorder = recordSpans()
afterAll(recorder.stop)

/** The same span that OpenTelemetry instrumentation creates */
async function instrumented(library: string, attributes: Attributes, work = (_: Span) => {}) {
  const [span] = await recorder.inRequest(() => {
    const kind = 'url.path' in attributes ? SpanKind.SERVER : SpanKind.CLIENT
    const own = trace
      .getTracer(`@opentelemetry/instrumentation-${library}`)
      .startSpan('GET', { kind, attributes })
    work(own)
    own.end()
  })
  return span!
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

test('a failed query of pg does not repeat the row that the database refused', async () => {
  const { status, events } = await instrumented('pg', { 'db.system.name': 'postgresql' }, (span) =>
    span.setStatus({
      code: SpanStatusCode.ERROR,
      message: 'invalid input syntax for type integer: "ada@example.com"',
    }),
  )
  const message = 'invalid input syntax for type integer: "?"'
  expect(status.message).toBe(message)
  expect(events[0]!.attributes!['exception.message']).toBe(message)
})

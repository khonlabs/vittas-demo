import { afterAll, afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { context, INVALID_SPAN_CONTEXT, propagation, trace } from '@opentelemetry/api'
import { hrTimeToMilliseconds } from '@opentelemetry/core'
import { addStep, type Next, RequestSpan, startStep, traceMiddleware, traceService } from '../src'
import { recordSpans } from './recorder'

const recorder = recordSpans()
afterAll(recorder.stop)
afterEach(() => {
  setSystemTime()
})

test.each([-3_600_000, 5_000])(
  'requests and steps are as long as they took when the system clock moves by %d ms while they run',
  async (moved) => {
    const spans = await recorder.inRequest(() => {
      const request = new RequestSpan(new Request('http://localhost/orders'), 'test')
      const step = startStep({ name: 'step', layer: 'handler', native: 'test' })!
      setSystemTime(Date.now() + moved)
      step.end()
      request.end({ status: 200 })
      // Too short to be sent until it fails, so its span is made at the end
      const short = startStep({ name: 'short', layer: 'handler', native: 'test', notableMs: 60_000 })!
      setSystemTime(Date.now() + moved)
      short.end(new Error('down'))
    })
    expect(spans.map(({ name }) => name)).toEqual(['step', 'GET', 'short'])
    for (const { duration } of spans) expect(hrTimeToMilliseconds(duration)).toBeWithin(0, 100)
  },
)

test('a span inside a context that answers every key with a span does not break the app', async () => {
  // The one of `@elysiajs/opentelemetry` does
  const foreign = {
    getValue: () => trace.wrapSpanContext(INVALID_SPAN_CONTEXT),
    setValue: () => foreign,
    deleteValue: () => foreign,
  }
  const spans = await recorder.inRequest(() =>
    context.with(foreign, () => trace.getTracer('app').startSpan('query').end()),
  )
  expect(spans.map(({ name }) => name)).toEqual(['query'])
})

test('a method of `traceService` that is a handler too has a step for each', async () => {
  const { list } = traceService({ list: () => Promise.resolve(1) }, 'orders')
  const handler = addStep(list, () => startStep({ name: 'handler', layer: 'handler', native: 'test' }))
  const spans = await recorder.inRequest(() => handler())
  expect(spans.map(({ name }) => name)).toContain('handler')
  expect(handler.name).toBe('list')
})

describe('traceMiddleware', () => {
  const step = (name: string) => startStep({ name, layer: 'middleware', native: 'test' })
  /** Runs a middleware, and a step in what comes after it */
  const pass = (middleware: (next: Next) => unknown, then = () => step('next')?.end()) =>
    recorder.inRequest(() =>
      traceMiddleware(step('middleware'), new EventEmitter() as ServerResponse, then, middleware),
    )
  const parentsOf = (spans: Awaited<ReturnType<typeof pass>>) => {
    const names = new Map(spans.map((span) => [span.spanContext().spanId, span.name]))
    return Object.fromEntries(
      spans.map((span) => [span.name, names.get(span.parentSpanContext!.spanId) ?? 'request']),
    )
  }

  test('what comes next is not inside the middleware', async () => {
    expect(parentsOf(await pass((next) => next()))).toEqual({ middleware: 'request', next: 'request' })
  })

  test('baggage that a middleware sets reaches what comes next', async () => {
    const baggage = propagation.createBaggage({ tenant: { value: 'acme' } })
    let tenant: string | undefined
    const spans = await pass(
      (next) => context.with(propagation.setBaggage(context.active(), baggage), next),
      () => {
        tenant = propagation.getActiveBaggage()?.getEntry('tenant')?.value
        step('next')?.end()
      },
    )
    expect(tenant).toBe('acme')
    expect(parentsOf(spans)).toEqual({ middleware: 'request', next: 'request' })
  })

  test('a span that a middleware opens around what comes next stays around it', async () => {
    const spans = await pass((next) =>
      trace.getTracer('app').startActiveSpan('tenant', (span) => {
        next()
        span.end()
      }),
    )
    expect(parentsOf(spans)).toEqual({ middleware: 'request', tenant: 'middleware', next: 'tenant' })
  })

  test('a middleware that goes on from the callback of another request stays in its own', async () => {
    let elsewhere = context.active()
    await recorder.inRequest(() => step('other')?.run(() => void (elsewhere = context.active())))
    const spans = await pass((next) => context.with(elsewhere, next))
    expect(parentsOf(spans)).toEqual({ middleware: 'request', next: 'request' })
  })
})

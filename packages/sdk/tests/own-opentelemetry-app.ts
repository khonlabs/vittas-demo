import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { propagation, trace } from '@opentelemetry/api'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { registerInstrumentations } from '@opentelemetry/instrumentation'
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis'
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg'
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici'
import { type ReadableSpan, TracerProvider } from '@opentelemetry/sdk-trace'
import { offer, setRoute, startAlone } from '@vittas/sdk'

/** An app with an OpenTelemetry of its own that starts before or after the SDK, as `register` of Next.js does */

const finished: ReadableSpan[] = []

function startOwn() {
  const provider = new TracerProvider({
    spanProcessors: [
      {
        onStart() {},
        onEnd: (span) => void finished.push(span),
        forceFlush: async () => {},
        shutdown: async () => {},
      },
    ],
  })
  trace.setGlobalTracerProvider(provider)
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  registerInstrumentations({
    tracerProvider: provider,
    instrumentations: [
      new PgInstrumentation(),
      new IORedisInstrumentation({ requireParentSpan: false }),
      new UndiciInstrumentation(),
    ],
  })
}

const steps = [startOwn, () => startAlone('express')]
for (const start of process.env.SDK_FIRST ? steps.toReversed() : steps) start()
offer()
// Modules that an app loads later, in both ways, so the instrumentation sees them twice
const { default: pg } = await import('pg')
const { Redis } = await import('ioredis')

/** The other service, which answers with every `traceparent` that it got */
const echo = createServer(({ rawHeaders }, response) => {
  response.end(JSON.stringify(rawHeaders.filter((_, index) => rawHeaders[index - 1] === 'traceparent')))
})
await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve))
const { port } = echo.address() as AddressInfo

createServer(async (_, response) => {
  setRoute('/')
  finished.length = 0
  const sent: unknown = await (await fetch(`http://127.0.0.1:${port}/`)).json()
  // Nothing answers there, and trying is enough for a span
  await new pg.Client({ host: '127.0.0.1', port: 1, user: 'nobody' }).connect().catch(() => {})
  const redis = new Redis({ host: '127.0.0.1', port: 1, lazyConnect: true, retryStrategy: () => null })
  await redis.get('key').catch(() => {})
  const spans = finished.map((span) => ({
    name: span.name,
    parent: `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`,
  }))
  response.end(JSON.stringify({ sent, spans }))
}).listen(Number(process.env.PORT), () => console.log('listening'))

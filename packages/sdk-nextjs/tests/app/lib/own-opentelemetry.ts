import { context, propagation, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { type ReadableSpan, TracerProvider } from '@opentelemetry/sdk-trace'

const print = ({ name, status, events }: ReadableSpan) =>
  console.log(`own span ${name} status=${status.code} events=${events.length}`)

/** An app that sent the spans of Next.js somewhere else before it had Vittas */
export function startOwn() {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  trace.setGlobalTracerProvider(
    new TracerProvider({
      spanProcessors: [{ onStart() {}, onEnd: print, forceFlush: async () => {}, shutdown: async () => {} }],
    }),
  )
}

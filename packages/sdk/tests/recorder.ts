import { context, propagation, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { type ReadableSpan, TracerProvider } from '@opentelemetry/sdk-trace'
import { CleaningProcessor } from '../src/processor'
import { type RequestLayer, setRuntime } from '../src/runtime'

/** Sets up OpenTelemetry to keep spans in memory, for testing parts that need no server */
export function recordSpans(layers: Record<string, RequestLayer> = {}) {
  const finished: ReadableSpan[] = []
  const provider = new TracerProvider({
    spanProcessors: [new CleaningProcessor({ add: (span) => void finished.push(span) })],
  })
  trace.setGlobalTracerProvider(provider)
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  setRuntime({
    framework: 'test',
    ownsProvider: true,
    sendsLogs: false,
    layers,
    flush: async () => true,
  })

  return {
    /** Spans that ended during `run`, in the order they ended, without the request span around them */
    async inRequest(run: () => unknown) {
      finished.length = 0
      const request = trace.getTracer('test').startSpan('request')
      await context.with(trace.setSpan(context.active(), request), async () => run())
      request.end()
      return finished.filter((span) => span.name !== 'request')
    },
    spans: () => finished,
    stop() {
      trace.disable()
      context.disable()
      propagation.disable()
      setRuntime(undefined)
    },
  }
}

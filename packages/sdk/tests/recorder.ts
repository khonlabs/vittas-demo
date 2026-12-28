import { context, createNoopMeter, propagation, trace } from '@opentelemetry/api'
import { type ReadableSpan, TracerProvider } from '@opentelemetry/sdk-trace'
import { contexts } from '../src/contexts'
import { offerProviders } from '../src/offer'
import { CleaningProcessor } from '../src/processor'
import { type RequestLayer, SCOPE, setRuntime } from '../src/runtime'
import { offer } from '../src/start'

/** Runs the SDK without sending anything. It keeps the spans in memory, for testing parts that need no server. */
export function recordSpans(layers: Record<string, RequestLayer> = {}) {
  const finished: ReadableSpan[] = []
  const processor = new CleaningProcessor({ add: (span) => void finished.push(span) })
  const provider = new TracerProvider({ spanProcessors: [processor] })
  setRuntime({
    tracer: provider.getTracer(SCOPE),
    meter: createNoopMeter(),
    framework: 'test',
    layers,
    offer: () => offerProviders(provider),
    flush: async () => {},
  })

  offer()

  return {
    provider,
    /** Spans that ended during `run`, in the order they ended, without the request span around them */
    async inRequest(run: () => unknown) {
      finished.length = 0
      const request = provider.getTracer('test').startSpan('request')
      await contexts.with(trace.setSpan(contexts.active(), request), async () => run())
      request.end()
      processor.releaseAll()
      return finished.filter((span) => span.name !== 'request')
    },
    spans() {
      processor.releaseAll()
      return finished
    },
    stop() {
      trace.disable()
      context.disable()
      propagation.disable()
      setRuntime(undefined)
    },
  }
}

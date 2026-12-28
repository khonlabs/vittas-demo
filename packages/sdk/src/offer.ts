import {
  context,
  type LoggerProvider,
  logs,
  type MeterProvider,
  metrics,
  propagation,
  trace,
  type TracerProvider,
} from '@opentelemetry/api'
import { contexts } from './contexts'
import { propagator } from './propagation'

/** What an app has set up for OpenTelemetry, whichever version it has. Asking first keeps `@opentelemetry/api` from reporting a second one as a mistake. */
type Taken = Partial<Record<'trace' | 'metrics' | 'logs', unknown>>
const readTaken = () =>
  (globalThis as Record<symbol, unknown>)[Symbol.for('opentelemetry.js.api.1')] as Taken | undefined

/**
 * OpenTelemetry has one place for the whole process where libraries find out how to send.
 * The SDK works without it, so what the app has put there stays. An app that has nothing there gets the spans, logs and metrics of its libraries too.
 */
export function offerProviders(traces: TracerProvider, lines?: LoggerProvider, numbers?: MeterProvider) {
  const taken = readTaken() ?? {}
  if (!taken.trace) {
    trace.setGlobalTracerProvider(traces)
    context.setGlobalContextManager(contexts)
    propagation.setGlobalPropagator(propagator)
  }
  if (lines && !taken.logs) logs.setGlobalLoggerProvider(lines)
  if (numbers && !taken.metrics) metrics.setGlobalMeterProvider(numbers)
}

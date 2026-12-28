import { type Context, defaultTextMapGetter, defaultTextMapSetter, ROOT_CONTEXT } from '@opentelemetry/api'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { contexts } from './contexts'

/** Headers or metadata that travel with a message, such as `traceparent` */
export type Carrier = Record<string, unknown>

export const propagator = new W3CTraceContextPropagator()

/** What a message has to carry so that whoever handles it continues the current trace. Empty outside a trace. */
export function sendContext(from: Context = contexts.active()): Record<string, string> {
  const carrier: Record<string, string> = {}
  propagator.inject(from, carrier, defaultTextMapSetter)
  return carrier
}

/** The trace of the sender. Without one in the message, the work gets its own trace. */
export const receiveContext = (carrier: Carrier | undefined) =>
  propagator.extract(ROOT_CONTEXT, carrier ?? {}, defaultTextMapGetter)

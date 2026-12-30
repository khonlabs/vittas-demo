import {
  type Context,
  context,
  createContextKey,
  defaultTextMapGetter,
  defaultTextMapSetter,
  ROOT_CONTEXT,
  type TextMapGetter,
  trace,
  TraceFlags,
} from '@opentelemetry/api'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { type Sampler, SamplingDecision } from '@opentelemetry/sdk-trace'
import { contexts } from './contexts'

/** Headers or metadata that travel with a message, such as `traceparent` */
export type Carrier = Record<string, unknown>

export const propagator = new W3CTraceContextPropagator()

/**
 * Whether this app keeps the trace is up to its own OpenTelemetry, when it has one.
 * Without it, this finds our span, which has what the caller said.
 */
function withFlagOfApp(from: Context) {
  const ours = trace.getSpanContext(from)
  const own = trace.getSpanContext(context.active())
  return ours && own ? trace.setSpanContext(from, { ...ours, traceFlags: own.traceFlags }) : from
}

/** What a message has to carry so that whoever handles it continues the current trace. Empty outside a trace. */
export function sendContext(from: Context = contexts.active()): Record<string, string> {
  const carrier: Record<string, string> = {}
  propagator.inject(withFlagOfApp(from), carrier, defaultTextMapSetter)
  return carrier
}

const SENDER = createContextKey('vittas.sender')

/** The span that asked for the work in this context, as its message said */
export const senderOf = (context: Context) => context.getValue(SENDER) as string | undefined

/** What `outer` has, and the trace of the sender */
export function receiveInto<Message>(outer: Context, message: Message, getter: TextMapGetter<Message>) {
  const received = propagator.extract(outer, message, getter)
  const sender = trace.getSpanContext(received)
  return sender?.isRemote ? received.setValue(SENDER, sender.spanId) : received
}

/** The trace of the sender. Without one in the message, the work gets its own trace. */
export const receiveContext = (carrier: Carrier | undefined) =>
  receiveInto(ROOT_CONTEXT, carrier ?? {}, defaultTextMapGetter)

/**
 * The receiver decides which traces to keep, so everything is recorded and the stats count every request.
 * A caller can say that it does not keep the trace. The services that this app calls are told the same, because some of them go by it.
 */
export const recordEverything: Sampler = {
  shouldSample(context) {
    const caller = trace.getSpanContext(context)
    const isLeftOut = caller !== undefined && !(caller.traceFlags & TraceFlags.SAMPLED)
    return { decision: isLeftOut ? SamplingDecision.RECORD : SamplingDecision.RECORD_AND_SAMPLED }
  },
  toString: () => 'recordEverything',
}

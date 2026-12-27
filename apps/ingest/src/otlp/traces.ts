import { inferFramework, inferLayer, type RawException, type Span, type SpanKind } from '@vitthas/core'
import { FW } from '@vitthas/semantics'
import {
  type Attributes,
  jsonAttributes,
  type JsonKeyValue,
  type JsonResource,
  protobufAttributes,
} from './attributes'
import { decoder, hex } from './decode'
import { ExportTraceServiceRequestSchema } from './gen/opentelemetry/proto/collector/trace/v1/trace_service_pb'
import {
  cleanAttributes,
  instanceOf,
  isAcceptedTime,
  MAX_STACK,
  MAX_VALUE,
  nanoToMs,
  normalizer,
  processOf,
  sourceOf,
  SPAN_ID,
  TRACE_ID,
} from './normalize'

type OtlpEvent = { name: string; attributes: Attributes }
type OtlpSpan = {
  traceId: string
  spanId: string
  parentSpanId: string
  name: string
  kind: number
  startNano: bigint
  endNano: bigint
  attributes: Attributes
  statusCode: number
  statusMessage: string
  events: OtlpEvent[]
}

type JsonSpan = {
  traceId?: string
  spanId?: string
  parentSpanId?: string
  name?: string
  kind?: number
  startTimeUnixNano?: string | number
  endTimeUnixNano?: string | number
  attributes?: JsonKeyValue[]
  status?: { code?: number; message?: string }
  events?: { name?: string; attributes?: JsonKeyValue[] }[]
}
type JsonRequest = {
  resourceSpans?: { resource?: JsonResource; scopeSpans?: { spans?: JsonSpan[] }[] }[]
}

export const decodeTraces = decoder(
  ExportTraceServiceRequestSchema,
  ({ resourceSpans }) =>
    resourceSpans.map(({ resource, scopeSpans }) => ({
      resource: protobufAttributes(resource?.attributes),
      items: scopeSpans.flatMap(({ spans }) =>
        spans.map((span): OtlpSpan => ({
          traceId: hex(span.traceId),
          spanId: hex(span.spanId),
          parentSpanId: hex(span.parentSpanId),
          name: span.name,
          kind: span.kind,
          startNano: span.startTimeUnixNano,
          endNano: span.endTimeUnixNano,
          attributes: protobufAttributes(span.attributes),
          statusCode: span.status?.code ?? 0,
          statusMessage: span.status?.message ?? '',
          events: span.events.map((event) => ({
            name: event.name,
            attributes: protobufAttributes(event.attributes),
          })),
        })),
      ),
    })),
  ({ resourceSpans = [] }: JsonRequest) =>
    resourceSpans.map(({ resource, scopeSpans = [] }) => ({
      resource: jsonAttributes(resource?.attributes),
      items: scopeSpans.flatMap(({ spans = [] }) =>
        spans.map((span): OtlpSpan => ({
          traceId: (span.traceId ?? '').toLowerCase(),
          spanId: (span.spanId ?? '').toLowerCase(),
          parentSpanId: (span.parentSpanId ?? '').toLowerCase(),
          name: String(span.name ?? ''),
          kind: span.kind ?? 0,
          startNano: BigInt(span.startTimeUnixNano ?? 0),
          endNano: BigInt(span.endTimeUnixNano ?? 0),
          attributes: jsonAttributes(span.attributes),
          statusCode: span.status?.code ?? 0,
          statusMessage: String(span.status?.message ?? ''),
          events: (span.events ?? []).map((event): OtlpEvent => ({
            name: event.name ?? '',
            attributes: jsonAttributes(event.attributes),
          })),
        })),
      ),
    })),
)

/** Values of the OTLP enums SpanKind and StatusCode */
const KINDS: SpanKind[] = ['internal', 'internal', 'server', 'client', 'producer', 'consumer']
const STATUS_ERROR = 2

const exceptionsOf = (events: OtlpEvent[], resource: Attributes, endMs: number): RawException[] =>
  events
    .filter((event) => event.name === 'exception')
    .map(({ attributes: a }) => ({
      type: a['exception.type'] || 'Error',
      message: (a['exception.message'] ?? '').slice(0, MAX_VALUE),
      stacktrace: (a['exception.stacktrace'] ?? '').slice(0, MAX_STACK),
      process: processOf(resource, endMs),
    }))

export const normalizeTraces = normalizer((resource, span: OtlpSpan, now): Span | null => {
  const startMs = nanoToMs(span.startNano)
  const valid =
    TRACE_ID.test(span.traceId) &&
    SPAN_ID.test(span.spanId) &&
    span.endNano >= span.startNano &&
    isAcceptedTime(startMs, now)
  if (!valid) return null
  const kind = KINDS[span.kind] ?? 'internal'
  const attributes = cleanAttributes(span.attributes)
  return {
    ...sourceOf(resource),
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: SPAN_ID.test(span.parentSpanId) ? span.parentSpanId : null,
    instance: instanceOf(resource),
    name: span.name.slice(0, MAX_VALUE),
    kind,
    startMs,
    durationMs: nanoToMs(span.endNano - span.startNano),
    framework: inferFramework(attributes) || resource[FW.name] || '',
    layer: inferLayer(kind, attributes),
    native: attributes[FW.native] ?? '',
    failed: span.statusCode === STATUS_ERROR,
    statusMessage: span.statusMessage.slice(0, MAX_VALUE),
    attributes,
    exceptions: exceptionsOf(span.events, resource, nanoToMs(span.endNano)),
  }
})

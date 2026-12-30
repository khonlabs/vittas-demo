import { inferFramework, inferLayer, type RawException, type Span, type SpanKind } from '@vittas/core'
import { FW } from '@vittas/semantics'
import {
  type Attributes,
  jsonAttributes,
  type JsonEnum,
  jsonEnum,
  type JsonKeyValue,
  type JsonResource,
  MAX_PER_ITEM,
  protobufAttributes,
} from './attributes'
import { decoder, hex } from './decode'
import { ExportTraceServiceRequestSchema } from './gen/opentelemetry/proto/collector/trace/v1/trace_service_pb'
import {
  Span_SpanKindSchema,
  SpanFlags,
  Status_StatusCodeSchema,
} from './gen/opentelemetry/proto/trace/v1/trace_pb'
import { nameWithKnownMethod } from './http-method'
import {
  clean,
  cleanAttributes,
  isAcceptedTime,
  MAX_NAME,
  MAX_STACK,
  nanoToMs,
  normalizer,
  SPAN_ID,
  TRACE_ID,
} from './normalize'

type OtlpSpan = {
  traceId: string
  spanId: string
  parentSpanId: string
  flags: number
  name: string
  kind: number
  startNano: bigint
  endNano: bigint
  attributes: Attributes
  statusCode: number
  statusMessage: string
  exceptions: Attributes[]
}

type JsonSpan = {
  traceId?: string | null
  spanId?: string | null
  parentSpanId?: string | null
  flags?: number | string | null
  name?: string | null
  kind?: JsonEnum
  startTimeUnixNano?: string | number | null
  endTimeUnixNano?: string | number | null
  attributes?: JsonKeyValue[] | null
  status?: { code?: JsonEnum; message?: string | null } | null
  events?: { name?: string | null; attributes?: JsonKeyValue[] | null }[] | null
}
type JsonRequest = {
  resourceSpans?:
    { resource?: JsonResource | null; scopeSpans?: { spans?: JsonSpan[] | null }[] | null }[] | null
}

/** Other events of a span are not used */
const isException = ({ name }: { name?: string | null }) => name === 'exception'

export const decodeTraces = decoder(
  ExportTraceServiceRequestSchema,
  ({ resourceSpans }) =>
    resourceSpans.values().map(({ resource, scopeSpans }) => ({
      resource: protobufAttributes(resource?.attributes),
      items: scopeSpans.values().flatMap(({ spans }) =>
        spans.values().map((span): OtlpSpan => ({
          traceId: hex(span.traceId),
          spanId: hex(span.spanId),
          parentSpanId: hex(span.parentSpanId),
          flags: span.flags,
          name: span.name,
          kind: span.kind,
          startNano: span.startTimeUnixNano,
          endNano: span.endTimeUnixNano,
          attributes: protobufAttributes(span.attributes),
          statusCode: span.status?.code ?? 0,
          statusMessage: span.status?.message ?? '',
          exceptions: span.events
            .filter(isException)
            .slice(0, MAX_PER_ITEM)
            .map(({ attributes }) => protobufAttributes(attributes)),
        })),
      ),
    })),
  ({ resourceSpans }: JsonRequest) =>
    (resourceSpans ?? []).values().map(({ resource, scopeSpans }) => ({
      resource: jsonAttributes(resource?.attributes),
      items: (scopeSpans ?? []).values().flatMap(({ spans }) =>
        (spans ?? []).values().map((span): OtlpSpan => ({
          traceId: (span.traceId ?? '').toLowerCase(),
          spanId: (span.spanId ?? '').toLowerCase(),
          parentSpanId: (span.parentSpanId ?? '').toLowerCase(),
          flags: Number(span.flags ?? 0),
          name: String(span.name ?? ''),
          kind: jsonEnum(Span_SpanKindSchema, span.kind),
          startNano: BigInt(span.startTimeUnixNano ?? 0),
          endNano: BigInt(span.endTimeUnixNano ?? 0),
          attributes: jsonAttributes(span.attributes),
          statusCode: jsonEnum(Status_StatusCodeSchema, span.status?.code),
          statusMessage: String(span.status?.message ?? ''),
          exceptions: (span.events ?? [])
            .filter(isException)
            .slice(0, MAX_PER_ITEM)
            .map(({ attributes }) => jsonAttributes(attributes)),
        })),
      ),
    })),
  ({ exceptions }) => 1 + exceptions.length,
)

/** Values of the OTLP enums SpanKind and StatusCode */
const KINDS: SpanKind[] = ['internal', 'internal', 'server', 'client', 'producer', 'consumer']
const STATUS_ERROR = 2

/** The app says where the parent ran, and it was another process */
const REMOTE_PARENT = SpanFlags.CONTEXT_HAS_IS_REMOTE_MASK | SpanFlags.CONTEXT_IS_REMOTE_MASK

export const normalizeTraces = normalizer((sender, span: OtlpSpan, now): Span | null => {
  const startMs = nanoToMs(span.startNano)
  const endMs = nanoToMs(span.endNano)
  const valid =
    TRACE_ID.test(span.traceId) &&
    SPAN_ID.test(span.spanId) &&
    span.endNano >= span.startNano &&
    isAcceptedTime(startMs, now) &&
    isAcceptedTime(endMs, now)
  if (!valid) return null
  const kind = KINDS[span.kind] ?? 'internal'
  const attributes = cleanAttributes(span.attributes)
  const layer = inferLayer(kind, attributes)
  const native = clean(attributes[FW.native] ?? '', MAX_NAME)
  return {
    ...sender.source,
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: SPAN_ID.test(span.parentSpanId) ? span.parentSpanId : null,
    hasRemoteParent: (span.flags & REMOTE_PARENT) === REMOTE_PARENT,
    instance: sender.instance,
    name: clean(nameWithKnownMethod(span.name, { layer, native, attributes: span.attributes })),
    kind,
    startMs,
    durationMs: nanoToMs(span.endNano - span.startNano),
    framework: clean(inferFramework(attributes), MAX_NAME) || sender.framework,
    layer,
    native,
    failed: span.statusCode === STATUS_ERROR,
    statusMessage: clean(span.statusMessage),
    attributes,
    exceptions: span.exceptions.map((exception): RawException => ({
      type: clean(exception['exception.type'] || 'Error', MAX_NAME),
      message: clean(exception['exception.message'] ?? ''),
      stacktrace: clean(exception['exception.stacktrace'] ?? '', MAX_STACK),
      process: sender.processAt(endMs),
    })),
  }
})

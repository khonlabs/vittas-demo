import type { AssembledTrace, Log, MetricPoint, Route, SamplingDecision, Source, Span } from '@vitthas/core'
import type {
  ExceptionsRecord,
  LogsRecord,
  Metric_pointsRecord,
  RequestsRecord,
  SpansRecord,
} from './schema.generated'

/** A row as it is written. ClickHouse works out the other columns itself. */
type Written<Row> = Omit<Row, 'imported_at' | 'series'>

/** What one assembled trace becomes */
export type TraceRows = {
  requests: Written<RequestsRecord>[]
  spans: Written<SpansRecord>[]
  exceptions: Written<ExceptionsRecord>[]
}

/** Every table that received data goes into */
export type TelemetryRows = TraceRows & {
  logs: Written<LogsRecord>[]
  metric_points: Written<Metric_pointsRecord>[]
}

const isoMillis = (ms: number) => new Date(ms).toISOString()

/** Date holds only milliseconds, so add the microseconds here */
function isoMicros(ms: number) {
  const whole = Math.floor(ms)
  const micros = Math.floor((ms - whole) * 1000)
  return `${new Date(whole).toISOString().slice(0, -1)}${String(micros).padStart(3, '0')}Z`
}

/** JSON has no exact numbers of 64 bits, so ClickHouse takes them as text */
const toUInt64 = (n: number | null) => (n === null ? null : String(n))

/** Empty for work that belongs to no request */
const routeOf = (route: Route | null) => ({
  route_id: route?.id ?? '',
  method: route?.method ?? '',
  route: route?.path ?? '',
})

const sourceOf = ({ service, serviceVersion, environment }: Source) => ({
  service,
  service_version: serviceVersion,
  environment,
})

const serviceOf = (span: Span) => ({ ...sourceOf(span), framework: span.framework })

/** Turns an assembled trace into rows. Requests and errors always get rows, spans only for traces that are kept. */
export function toRows(projectId: string, trace: AssembledTrace, sampling: SamplingDecision): TraceRows {
  const ids = { project_id: projectId, trace_id: trace.traceId }
  return {
    requests: trace.requests.map((request) => ({
      ...ids,
      ...serviceOf(request.entry),
      span_id: request.entry.spanId,
      instance: request.entry.instance,
      start_time: isoMillis(request.entry.startMs),
      duration_ms: request.entry.durationMs,
      is_root: request.isRoot,
      ...routeOf(request.route),
      status_code: request.statusCode ?? 0,
      request_bytes: toUInt64(request.requestBytes),
      response_bytes: toUInt64(request.responseBytes),
      failed: request.failed,
      layers: request.layers,
      service_layers: request.serviceLayers,
      fingerprint: request.fingerprint ?? '',
      sampled: sampling.keep,
      sample_reason: sampling.reason ?? '',
    })),
    spans: sampling.keep
      ? trace.spans.map((span) => ({
          ...ids,
          ...serviceOf(span),
          ...routeOf(span.route),
          span_id: span.spanId,
          parent_span_id: span.parentSpanId ?? '',
          start_time: isoMicros(span.startMs),
          duration_ms: span.durationMs,
          self_ms: span.selfMs,
          name: span.name,
          kind: span.kind,
          layer: span.layer,
          native: span.native,
          failed: span.failed,
          status_message: span.statusMessage,
          attributes: span.attributes,
        }))
      : [],
    exceptions: trace.exceptions.map((exception) => ({
      ...ids,
      ...serviceOf(exception.span),
      fingerprint: exception.fingerprint,
      time: isoMillis(exception.span.startMs + exception.span.durationMs),
      span_id: exception.span.spanId,
      ...routeOf(exception.route),
      layer: exception.span.layer,
      native: exception.span.native,
      span_name: exception.span.name,
      type: exception.type,
      message: exception.message,
      stack: exception.stack,
      host: exception.process.host,
      runtime: exception.process.runtime,
      uptime_ms: exception.process.uptimeMs,
      uncaught: exception.uncaught,
    })),
  }
}

export const toLogRows = (projectId: string, logs: Log[]): TelemetryRows['logs'] =>
  logs.map((log) => ({
    project_id: projectId,
    ...sourceOf(log),
    time: isoMicros(log.timeMs),
    level: log.level,
    logger: log.logger,
    trace_id: log.traceId ?? '',
    span_id: log.spanId ?? '',
    message: log.message,
    attributes: log.attributes,
  }))

export const toMetricRows = (projectId: string, points: MetricPoint[]): TelemetryRows['metric_points'] =>
  points.map((point) => ({
    project_id: projectId,
    ...sourceOf(point),
    metric: point.metric,
    description: point.description,
    unit: point.unit,
    kind: point.kind,
    cumulative: point.cumulative,
    instance: point.instance,
    attributes: point.attributes,
    start_time: isoMillis(point.startMs),
    time: isoMillis(point.timeMs),
    value: point.value,
    count: String(point.count),
    sum: point.sum,
    buckets: Object.fromEntries(
      [...point.buckets].map(([upper, count]) => [
        upper === Number.POSITIVE_INFINITY ? 'inf' : String(upper),
        String(count),
      ]),
    ),
    'exemplars.time': point.exemplars.map(({ timeMs }) => isoMillis(timeMs)),
    'exemplars.value': point.exemplars.map(({ value }) => value),
    'exemplars.trace_id': point.exemplars.map(({ traceId }) => traceId),
    'exemplars.span_id': point.exemplars.map(({ spanId }) => spanId ?? ''),
  }))

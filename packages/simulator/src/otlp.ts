import { FW, LOG_LEVELS } from '@vitthas/semantics'
import { processAt, type SimSpan, type SimTrace } from './generate'
import { logsOf, type SimLog } from './logs'
import type { Buckets, SimPoint } from './meter'
import type { Failure, Scenario } from './scenario'

const KIND = { internal: 1, server: 2, client: 3, consumer: 5 } as const
const STATUS_ERROR = 2
const CUMULATIVE = 2
const SCOPE = { name: '@vitthas/simulator' }

const attributesOf = (values: Record<string, string | number>) =>
  Object.entries(values).map(([key, value]) => ({
    key,
    value: typeof value === 'number' ? { intValue: String(value) } : { stringValue: value },
  }))

const nano = (ms: number) => String(BigInt(Math.round(ms * 1000)) * 1000n)

/** One resource for each service and version, the way each process sends its own data */
function byProcess<Item extends { service: string; version: string }>(items: Item[]) {
  const groups = Map.groupBy(items, ({ service, version }) => `${service}-${version}`)
  return [...groups].map(([instance, own]) => ({
    resource: {
      attributes: attributesOf({
        'service.name': own[0]!.service,
        'service.version': own[0]!.version,
        'service.instance.id': instance,
      }),
    },
    own,
  }))
}

function kindOf({ node }: SimSpan) {
  if (node.layer === 'request') return KIND.server
  if (node.layer === 'job') return KIND.consumer
  if (node.layer === 'db' || node.layer === 'external') return KIND.client
  return KIND.internal
}

const renderStack = ({ type, message, stack }: Failure) =>
  [`${type}: ${message}`, ...stack.map((f) => `    at ${f.fn} (${f.file}:${f.line}:1)`)].join('\n')

/** An error looks the same on a span and on a log */
const exceptionOf = (error: Failure) => ({
  'exception.type': error.type,
  'exception.message': error.message,
  'exception.stacktrace': renderStack(error),
})

const LIST = /(s|search)$/

/**
 * A list is bigger than one thing, and an error only has a message.
 * The id of the span makes them differ, because taking more random numbers would change the rest of the scenario.
 */
function bodySizes({ id }: SimSpan, method: string, route: string, status: number) {
  const varied = 0.5 + Number.parseInt(id.slice(0, 4), 16) / 0xffff
  const typical = status >= 400 ? 120 : method !== 'GET' ? 340 : LIST.test(route) ? 24_000 : 1_800
  return {
    'http.request.body.size': method === 'GET' ? 0 : Math.round(640 * varied),
    'http.response.body.size': Math.round(typical * varied),
  }
}

/** Where a service receives a request, with HTTP attributes from the semantic conventions, as a real SDK sends them */
function entryAttributes(span: SimSpan, trace: SimTrace): Record<string, string | number> {
  if (span.node.layer === 'job') return { 'messaging.destination.name': trace.route.path }
  if (span.node.layer !== 'request') return {}
  const [method = 'GET', route = '/'] = span.node.name.split(' ')
  const status = span.parentId === null ? trace.status : span.failed ? 500 : 200
  return {
    'http.request.method': method,
    'http.route': route,
    'http.response.status_code': status,
    ...bodySizes(span, method, route, status),
  }
}

/** A request that handled the error and answered successfully is not a failure */
const isFailed = (span: SimSpan, trace: SimTrace) =>
  span.failed && !(span.parentId === null && trace.status < 500)

const toOtlpSpan = (span: SimSpan, trace: SimTrace, shift: number) => ({
  traceId: trace.id,
  spanId: span.id,
  parentSpanId: span.parentId ?? undefined,
  name: span.node.name,
  kind: kindOf(span),
  startTimeUnixNano: nano(span.start + shift),
  endTimeUnixNano: nano(span.start + span.duration + shift),
  attributes: attributesOf({
    [FW.name]: span.node.framework,
    [FW.layer]: span.node.layer,
    [FW.native]: span.node.native,
    ...entryAttributes(span, trace),
    ...span.node.attributes,
  }),
  status: isFailed(span, trace) ? { code: STATUS_ERROR } : {},
  events: span.node.error
    ? [
        {
          name: 'exception',
          timeUnixNano: nano(span.start + span.duration + shift),
          attributes: attributesOf(exceptionOf(span.node.error)),
        },
      ]
    : [],
})

/** An ExportTraceServiceRequest as JSON. `shift` moves scenario time to real time. */
export function toOtlpTraces(scenario: Scenario, traces: SimTrace[], shift: number) {
  const spans = traces.flatMap((trace) =>
    trace.spans.map((span) => {
      const { service } = span.node
      return { service, version: processAt(scenario, service, span.start).version, span, trace }
    }),
  )
  return {
    resourceSpans: byProcess(spans).map(({ resource, own }) => ({
      resource,
      scopeSpans: [{ scope: SCOPE, spans: own.map(({ span, trace }) => toOtlpSpan(span, trace, shift)) }],
    })),
  }
}

const toOtlpLog = ({ ts, traceId, spanId, level, message, attributes, error }: SimLog, shift: number) => ({
  timeUnixNano: nano(ts + shift),
  traceId,
  spanId,
  // OpenTelemetry gives each level four numbers and the first one is the usual
  severityNumber: LOG_LEVELS.indexOf(level) * 4 + 1,
  body: { stringValue: message },
  attributes: attributesOf({ ...attributes, ...(error && exceptionOf(error)) }),
})

/** An ExportLogsServiceRequest with what the services logged during these traces */
export function toOtlpLogs(scenario: Scenario, traces: SimTrace[], shift: number) {
  const logs = traces
    .flatMap((trace) => logsOf(scenario, trace))
    .map((log) => ({ ...log, version: processAt(scenario, log.service, log.ts).version }))
  return {
    resourceLogs: byProcess(logs).map(({ resource, own }) => ({
      resource,
      scopeLogs: [...Map.groupBy(own, ({ logger }) => logger)].map(([name, lines]) => ({
        scope: { name },
        logRecords: lines.map((log) => toOtlpLog(log, shift)),
      })),
    })),
  }
}

const toOtlpHistogram = (sum: number, { bounds, counts }: Buckets) => ({
  count: String(counts.reduce((total, count) => total + count, 0)),
  sum,
  explicitBounds: bounds,
  bucketCounts: counts.map(String),
})

function toOtlpMetric(points: SimPoint[], shift: number) {
  const { name, unit, description, since, buckets } = points[0]!
  const dataPoints = points.map(({ ts, value, attributes = {}, since, buckets, exemplars = [] }) => ({
    timeUnixNano: nano(ts + shift),
    startTimeUnixNano: since === undefined ? undefined : nano(since + shift),
    attributes: attributesOf(attributes),
    exemplars: exemplars.map((exemplar) => ({
      timeUnixNano: nano(exemplar.ts + shift),
      asDouble: exemplar.value,
      traceId: exemplar.traceId,
      spanId: exemplar.spanId,
    })),
    ...(buckets ? toOtlpHistogram(value, buckets) : { asDouble: value }),
  }))
  const totals = { dataPoints, aggregationTemporality: CUMULATIVE }
  const data = () => {
    if (since === undefined) return { gauge: { dataPoints } }
    return buckets ? { histogram: totals } : { sum: { ...totals, isMonotonic: true } }
  }
  return { name, unit, description, ...data() }
}

/** An ExportMetricsServiceRequest */
export const toOtlpMetrics = (points: SimPoint[], shift: number) => ({
  resourceMetrics: byProcess(points).map(({ resource, own }) => ({
    resource,
    scopeMetrics: [
      {
        scope: SCOPE,
        metrics: [...Map.groupBy(own, ({ name }) => name).values()].map((same) => toOtlpMetric(same, shift)),
      },
    ],
  })),
})

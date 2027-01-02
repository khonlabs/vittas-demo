import { fromJson, type JsonValue } from '@bufbuild/protobuf'
import type { Buckets, Exemplar, MetricPoint } from '@vittas/core'
import { type Attributes, protobufAttributes } from './attributes'
import { decoder, hex } from './decode'
import {
  type ExportMetricsServiceRequest,
  ExportMetricsServiceRequestSchema,
} from './gen/opentelemetry/proto/collector/metrics/v1/metrics_service_pb'
import type { InstrumentationScope, KeyValue } from './gen/opentelemetry/proto/common/v1/common_pb'
import {
  AggregationTemporality,
  DataPointFlags,
  type Exemplar as OtlpExemplar,
  type ExponentialHistogramDataPoint,
  type HistogramDataPoint,
  type Metric,
  type NumberDataPoint,
} from './gen/opentelemetry/proto/metrics/v1/metrics_pb'
import {
  clean,
  cleanAttributes,
  isAcceptedTime,
  MAX_NAME,
  nanoToMs,
  normalizer,
  SPAN_ID,
  TRACE_ID,
} from './normalize'

/** The five kinds of OTLP data mean four things to us, see `MetricKindSchema` */
type Reading = Pick<MetricPoint, 'kind' | 'cumulative' | 'value' | 'count' | 'sum' | 'buckets'>
type OtlpPoint = Reading & {
  name: string
  description: string
  unit: string
  scope: string
  startNano: bigint
  timeNano: bigint
  attributes: Attributes
  exemplars: Exemplar[]
}

const NO_BUCKETS: Buckets = new Map()

/** Repeated in every data point. OpenTelemetry asks for at least 1,023 characters. */
const MAX_DESCRIPTION = 1_024

const numberOf = ({ value }: NumberDataPoint | OtlpExemplar) => Number(value.value ?? 0)
const single = (kind: 'gauge' | 'amount' | 'counter', value: number, cumulative = false): Reading => ({
  kind,
  cumulative,
  value,
  count: 0,
  sum: 0,
  buckets: NO_BUCKETS,
})

type Distribution = { count: bigint; sum?: number }
const distribution = ({ count, sum = 0 }: Distribution, cumulative: boolean, buckets: Buckets): Reading => ({
  kind: 'histogram',
  cumulative,
  value: 0,
  count: Number(count),
  sum,
  buckets,
})

/** There is one count more than there are bounds, for everything above the last one */
const explicitBuckets = ({ explicitBounds, bucketCounts }: HistogramDataPoint): Buckets =>
  new Map(
    bucketCounts.map((count, index) => [explicitBounds[index] ?? Number.POSITIVE_INFINITY, Number(count)]),
  )

/**
 * Exponential buckets are merged until a doubling is split into at most 2^3 of them.
 * Apps change the width of their buckets while they run, and two points can only be compared when theirs are the same.
 */
const FINEST_SCALE = 3

function exponentialBuckets(point: ExponentialHistogramDataPoint): Buckets {
  const { offset = 0, bucketCounts = [] } = point.positive ?? {}
  const merged = Math.max(0, point.scale - FINEST_SCALE)
  const base = 2 ** (2 ** (merged - point.scale))
  // Durations and sizes are never negative, so negative values are counted but not told apart
  const negative = (point.negative?.bucketCounts ?? []).reduce((sum, count) => sum + count, 0n)
  const buckets = new Map([[0, Number(point.zeroCount + negative)]])
  // An empty bucket below the first one says where the first one starts
  if (bucketCounts.length > 0) buckets.set(base ** (offset >> merged), 0)
  bucketCounts.forEach((count, index) => {
    const upper = base ** (((offset + index) >> merged) + 1)
    buckets.set(upper, (buckets.get(upper) ?? 0) + Number(count))
  })
  return buckets
}

type DataPoint = {
  startTimeUnixNano: bigint
  timeUnixNano: bigint
  flags: number
  attributes: KeyValue[]
  /** A summary has none */
  exemplars?: OtlpExemplar[]
}

type ReadId = (bytes: Uint8Array) => string

/** One without a trace leads nowhere */
const exemplarsOf = (exemplars: OtlpExemplar[], idOf: ReadId): Exemplar[] =>
  exemplars.flatMap((exemplar) => {
    const traceId = idOf(exemplar.traceId)
    const spanId = idOf(exemplar.spanId)
    const value = numberOf(exemplar)
    if (!TRACE_ID.test(traceId) || !Number.isFinite(value)) return []
    return {
      timeMs: nanoToMs(exemplar.timeUnixNano),
      value,
      traceId,
      spanId: SPAN_ID.test(spanId) ? spanId : null,
    }
  })

function pointsOf(
  { name, description, unit, data }: Metric,
  scope: string,
  idOf: ReadId,
): IteratorObject<OtlpPoint> {
  const read = <Point extends DataPoint>(points: Point[], readingOf: (point: Point) => Reading) =>
    points
      .values()
      // Says that a series ended, which is not a measurement
      .filter(({ flags }) => !(flags & DataPointFlags.NO_RECORDED_VALUE_MASK))
      .map((point) => ({
        name,
        description,
        unit,
        scope,
        startNano: point.startTimeUnixNano,
        timeNano: point.timeUnixNano,
        attributes: protobufAttributes(point.attributes),
        exemplars: exemplarsOf(point.exemplars ?? [], idOf),
        ...readingOf(point),
      }))
  const cumulative =
    data.value !== undefined &&
    'aggregationTemporality' in data.value &&
    data.value.aggregationTemporality !== AggregationTemporality.DELTA

  switch (data.case) {
    case 'gauge':
      return read(data.value.dataPoints, (point) => single('gauge', numberOf(point)))
    case 'sum':
      if (data.value.isMonotonic)
        return read(data.value.dataPoints, (point) => single('counter', numberOf(point), cumulative))
      // For a sum that can go down, such as open connections, the current amount is the answer and not how much it changed.
      // When only the change is sent, nobody knows the amount it began with, so it is not a number we can show.
      return read(data.value.dataPoints, (point) =>
        single('amount', cumulative ? numberOf(point) : Number.NaN),
      )
    case 'histogram':
      return read(data.value.dataPoints, (point) => distribution(point, cumulative, explicitBuckets(point)))
    case 'exponentialHistogram':
      return read(data.value.dataPoints, (point) =>
        distribution(point, cumulative, exponentialBuckets(point)),
      )
    case 'summary':
      // Percentiles that the app already calculated cannot be combined between processes, so only the average is left
      return read(data.value.dataPoints, (point) => distribution(point, true, NO_BUCKETS))
    default:
      return [].values()
  }
}

/** Two versions of one library in the same process count apart too */
const scopeOf = (scope?: InstrumentationScope) => [scope?.name, scope?.version].filter(Boolean).join('@')

const pointsByResource = ({ resourceMetrics }: ExportMetricsServiceRequest, idOf: ReadId) =>
  resourceMetrics.values().map(({ resource, scopeMetrics }) => ({
    resource: protobufAttributes(resource?.attributes),
    items: scopeMetrics.values().flatMap(({ scope, metrics }) => {
      const library = scopeOf(scope)
      return metrics.values().flatMap((metric) => pointsOf(metric, library, idOf))
    }),
  }))

/** OTLP writes ids as hex, but the standard protobuf JSON takes them for base64. Writing them as base64 again gives back the hex. */
const hexInJson: ReadId = (bytes) => Buffer.from(bytes).toString('base64').toLowerCase()

/**
 * One takes a byte in a request and 27 in a row, so without a limit 16 kB of compressed zeros become 400 MB of rows.
 * SDKs send at most 160 with a data point, which is still fine for each of the 8,192 from a Collector.
 */
const BUCKETS_PER_ITEM = 40

export const decodeMetrics = decoder(
  ExportMetricsServiceRequestSchema,
  (request) => pointsByResource(request, hex),
  (json: JsonValue) =>
    pointsByResource(
      fromJson(ExportMetricsServiceRequestSchema, json, { ignoreUnknownFields: true }),
      hexInJson,
    ),
  ({ buckets }: OtlpPoint) => 1 + buckets.size / BUCKETS_PER_ITEM,
)

/** Series are told apart by their attributes, so the same attributes in another order must stay the same series */
const sorted = (attributes: Attributes): Attributes =>
  Object.fromEntries(Object.entries(attributes).sort(([a], [b]) => (a < b ? -1 : 1)))

export const normalizeMetrics = normalizer((sender, point: OtlpPoint, now): MetricPoint | null => {
  const timeMs = nanoToMs(point.timeNano)
  const valid =
    point.name !== '' &&
    isAcceptedTime(timeMs, now) &&
    Number.isFinite(point.value) &&
    Number.isFinite(point.sum)
  if (!valid) return null
  return {
    ...sender.source,
    metric: clean(point.name, MAX_NAME),
    description: clean(point.description, MAX_DESCRIPTION),
    unit: clean(point.unit, MAX_NAME),
    kind: point.kind,
    cumulative: point.cumulative,
    instance: sender.instance,
    scope: clean(point.scope, MAX_NAME),
    attributes: sorted(cleanAttributes(point.attributes)),
    startMs: nanoToMs(point.startNano),
    timeMs,
    value: point.value,
    count: point.count,
    sum: point.sum,
    buckets: point.buckets,
    // Gauges and amounts are the state of the whole process, so the request that changed one last didn't cause it
    exemplars:
      point.kind === 'counter' || point.kind === 'histogram'
        ? point.exemplars.filter(({ timeMs }) => isAcceptedTime(timeMs, now))
        : [],
  }
})

import { fromJson, type JsonValue } from '@bufbuild/protobuf'
import type { Buckets, MetricPoint } from '@vitthas/core'
import { type Attributes, protobufAttributes } from './attributes'
import { decoder } from './decode'
import {
  type ExportMetricsServiceRequest,
  ExportMetricsServiceRequestSchema,
} from './gen/opentelemetry/proto/collector/metrics/v1/metrics_service_pb'
import type { KeyValue } from './gen/opentelemetry/proto/common/v1/common_pb'
import {
  AggregationTemporality,
  DataPointFlags,
  type ExponentialHistogramDataPoint,
  type HistogramDataPoint,
  type Metric,
  type NumberDataPoint,
} from './gen/opentelemetry/proto/metrics/v1/metrics_pb'
import { cleanAttributes, isAcceptedTime, MAX_VALUE, nanoToMs, normalizer, sourceOf } from './normalize'

/** The five kinds of OTLP data mean three things to us, see `MetricKindSchema` */
type Reading = Pick<MetricPoint, 'kind' | 'cumulative' | 'value' | 'count' | 'sum' | 'buckets'>
type OtlpPoint = Reading & {
  name: string
  description: string
  unit: string
  startNano: bigint
  timeNano: bigint
  attributes: Attributes
}

const NO_BUCKETS: Buckets = new Map()

const numberOf = ({ value }: NumberDataPoint) => Number(value.value ?? 0)
const single = (kind: 'gauge' | 'counter', value: number, cumulative = false): Reading => ({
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

type DataPoint = { startTimeUnixNano: bigint; timeUnixNano: bigint; flags: number; attributes: KeyValue[] }

function pointsOf({ name, description, unit, data }: Metric): OtlpPoint[] {
  const read = <Point extends DataPoint>(points: Point[], readingOf: (point: Point) => Reading) =>
    points
      // Says that a series ended, which is not a measurement
      .filter(({ flags }) => !(flags & DataPointFlags.NO_RECORDED_VALUE_MASK))
      .map((point) => ({
        name,
        description,
        unit,
        startNano: point.startTimeUnixNano,
        timeNano: point.timeUnixNano,
        attributes: protobufAttributes(point.attributes),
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
      // For a sum that can go down, such as open connections, the current value is the answer and not how much it changed
      return data.value.isMonotonic
        ? read(data.value.dataPoints, (point) => single('counter', numberOf(point), cumulative))
        : read(data.value.dataPoints, (point) => single('gauge', numberOf(point)))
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
      return []
  }
}

const pointsByResource = ({ resourceMetrics }: ExportMetricsServiceRequest) =>
  resourceMetrics.map(({ resource, scopeMetrics }) => ({
    resource: protobufAttributes(resource?.attributes),
    items: scopeMetrics.flatMap(({ metrics }) => metrics.flatMap(pointsOf)),
  }))

/** Metrics have no ids that matter, so the standard protobuf JSON can read them too */
export const decodeMetrics = decoder(ExportMetricsServiceRequestSchema, pointsByResource, (json: JsonValue) =>
  pointsByResource(fromJson(ExportMetricsServiceRequestSchema, json, { ignoreUnknownFields: true })),
)

/** The first one that is known tells processes of the same service apart */
const instanceOf = (resource: Attributes) =>
  resource['service.instance.id'] ||
  resource['k8s.pod.name'] ||
  resource['container.id'] ||
  [resource['host.name'], resource['process.pid']].filter(Boolean).join(':')

/** Series are told apart by their attributes, so the same attributes in another order must stay the same series */
const sorted = (attributes: Attributes): Attributes =>
  Object.fromEntries(Object.entries(attributes).sort(([a], [b]) => (a < b ? -1 : 1)))

export const normalizeMetrics = normalizer((resource, point: OtlpPoint, now): MetricPoint | null => {
  const timeMs = nanoToMs(point.timeNano)
  const valid =
    point.name !== '' &&
    isAcceptedTime(timeMs, now) &&
    Number.isFinite(point.value) &&
    Number.isFinite(point.sum)
  if (!valid) return null
  return {
    ...sourceOf(resource),
    metric: point.name.slice(0, MAX_VALUE),
    description: point.description.slice(0, MAX_VALUE),
    unit: point.unit,
    kind: point.kind,
    cumulative: point.cumulative,
    instance: instanceOf(resource),
    attributes: sorted(cleanAttributes(point.attributes)),
    startMs: nanoToMs(point.startNano),
    timeMs,
    value: point.value,
    count: point.count,
    sum: point.sum,
    buckets: point.buckets,
  }
})

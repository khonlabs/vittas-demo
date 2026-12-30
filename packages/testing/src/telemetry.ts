import { type ClickHouse, toLogRows, toMetricRows, toRows } from '@vittas/clickhouse'
import { assembleTrace, type Log, type MetricPoint, type RawException, type Span } from '@vittas/core'

const hex = (length: number) => crypto.randomUUID().replaceAll('-', '').slice(0, length)

const SHOP = { service: 'shop', serviceVersion: '1.0.0', environment: 'production' }

/** One successful HTTP request. Tests only give the part they are proving. */
export const requestSpan = ({ attributes, ...overrides }: Partial<Span> = {}): Span => ({
  ...SHOP,
  traceId: hex(32),
  spanId: hex(16),
  parentSpanId: null,
  hasRemoteParent: false,
  instance: 'shop-1',
  name: 'GET /orders',
  kind: 'server',
  startMs: Date.now() - 60_000,
  durationMs: 10,
  framework: 'express',
  layer: 'request',
  native: 'HTTP request',
  failed: false,
  statusMessage: '',
  attributes: {
    'http.request.method': 'GET',
    'http.route': '/orders',
    'http.response.status_code': overrides.failed ? '500' : '200',
    ...attributes,
  },
  exceptions: [],
  ...overrides,
})

/** An exception thrown in the app function `fn` */
export const exceptionIn = (fn: string, message = 'boom', type = 'TypeError'): RawException => ({
  type,
  message,
  stacktrace: `${type}: ${message}\n    at ${fn} (/srv/src/orders.ts:3:1)`,
  process: { host: 'shop-1', runtime: 'node 22.15.0', uptimeMs: 60_000 },
})

type TraceSpans = [Span, ...Span[]]

/** Stores several traces at once through the same steps as `ingest` */
export async function storeTraces(
  clickhouse: ClickHouse,
  projectId: string,
  traces: TraceSpans[],
  { sampled = true } = {},
) {
  const assembled = traces.map((spans) => assembleTrace(spans))
  const rows = assembled.map((trace) =>
    toRows(projectId, trace, sampled ? { keep: true, reason: 'baseline' } : { keep: false, reason: null }),
  )
  await clickhouse.insert(
    'requests',
    rows.flatMap((row) => row.requests),
  )
  await clickhouse.insert(
    'spans',
    rows.flatMap((row) => row.spans),
  )
  await clickhouse.insert(
    'exceptions',
    rows.flatMap((row) => row.exceptions),
  )
  return assembled
}

export async function storeTrace(
  clickhouse: ClickHouse,
  projectId: string,
  spans: TraceSpans,
  options?: { sampled?: boolean },
) {
  const [trace] = await storeTraces(clickhouse, projectId, [spans], options)
  return trace!
}

/** One line in the log of an app, written outside a request */
export const logLine = (overrides: Partial<Log> = {}): Log => ({
  ...SHOP,
  timeMs: Date.now() - 60_000,
  level: 'info',
  logger: '',
  message: 'Order created',
  traceId: null,
  spanId: null,
  attributes: {},
  ...overrides,
})

/** One value of a gauge. Counters also need `kind` and `cumulative`. */
export const metricPoint = (overrides: Partial<MetricPoint> = {}): MetricPoint => ({
  ...SHOP,
  metric: 'process.memory.usage',
  description: '',
  unit: 'By',
  kind: 'gauge',
  cumulative: false,
  instance: 'shop-1',
  scope: 'shop',
  attributes: {},
  startMs: 0,
  timeMs: Date.now() - 60_000,
  value: 0,
  count: 0,
  sum: 0,
  buckets: new Map(),
  exemplars: [],
  ...overrides,
})

export const storeLogs = (clickhouse: ClickHouse, projectId: string, logs: Log[]) =>
  clickhouse.insert('logs', toLogRows(projectId, logs))

export const storeMetrics = (clickhouse: ClickHouse, projectId: string, points: MetricPoint[]) =>
  clickhouse.insert('metric_points', toMetricRows(projectId, points))

/** Usage as if it was counted on the given days, which cannot be done by storing traces. Without a route it belongs to no request. */
export const storeUsage = (
  { client }: ClickHouse,
  projectId: string,
  rows: { day: string; bytes: number; route_id?: string; method?: string; route?: string }[],
) =>
  client.insert({
    table: 'usage_1d',
    values: rows.map((row) => ({
      project_id: projectId,
      kind: 'span',
      service: 'shop',
      records: 1,
      ...row,
    })),
    format: 'JSONEachRow',
  })

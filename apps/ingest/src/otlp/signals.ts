import type { Log, MetricPoint, Span } from '@vitthas/core'
import { decodeLogs, normalizeLogs } from './logs'
import { decodeMetrics, normalizeMetrics } from './metrics'
import type { Normalized } from './normalize'
import type { OtlpFormat } from './response'
import { logsResponse, metricsResponse, tracesResponse } from './response'
import { decodeTraces, normalizeTraces } from './traces'

/** One of the kinds of data that OpenTelemetry sends, each to its own path */
export type Signal<Item> = {
  read: (body: Uint8Array, format: OtlpFormat) => Normalized<Item>
  respond: (format: OtlpFormat, rejected: number) => Response
}

export const traces: Signal<Span> = {
  read: (body, format) => normalizeTraces(decodeTraces(body, format)),
  respond: tracesResponse,
}
export const logs: Signal<Log> = {
  read: (body, format) => normalizeLogs(decodeLogs(body, format)),
  respond: logsResponse,
}
export const metrics: Signal<MetricPoint> = {
  read: (body, format) => normalizeMetrics(decodeMetrics(body, format)),
  respond: metricsResponse,
}

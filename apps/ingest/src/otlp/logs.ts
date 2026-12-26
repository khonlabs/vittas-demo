import type { Log } from '@vitthas/core'
import { LOG_LEVELS, type LogLevel, logLevelOf } from '@vitthas/semantics'
import {
  type Attributes,
  jsonAttributes,
  type JsonKeyValue,
  type JsonResource,
  type JsonValue,
  jsonValue,
  protobufAttributes,
  protobufValue,
} from './attributes'
import { decoder, hex } from './decode'
import { ExportLogsServiceRequestSchema } from './gen/opentelemetry/proto/collector/logs/v1/logs_service_pb'
import {
  cleanAttributes,
  isAcceptedTime,
  MAX_VALUE,
  nanoToMs,
  normalizer,
  sourceOf,
  SPAN_ID,
  TRACE_ID,
} from './normalize'

type OtlpLog = {
  /** 0 when the logger did not say when it wrote the line */
  timeNano: bigint
  observedNano: bigint
  severity: number
  severityText: string
  scope: string
  body: string
  eventName: string
  traceId: string
  spanId: string
  attributes: Attributes
}

type JsonLog = {
  timeUnixNano?: string | number
  observedTimeUnixNano?: string | number
  severityNumber?: number
  severityText?: string
  body?: JsonValue
  eventName?: string
  attributes?: JsonKeyValue[]
  traceId?: string
  spanId?: string
}
type JsonRequest = {
  resourceLogs?: {
    resource?: JsonResource
    scopeLogs?: { scope?: { name?: string }; logRecords?: JsonLog[] }[]
  }[]
}

export const decodeLogs = decoder(
  ExportLogsServiceRequestSchema,
  ({ resourceLogs }) =>
    resourceLogs.map(({ resource, scopeLogs }) => ({
      resource: protobufAttributes(resource?.attributes),
      items: scopeLogs.flatMap(({ scope, logRecords }) =>
        logRecords.map((log): OtlpLog => ({
          timeNano: log.timeUnixNano,
          observedNano: log.observedTimeUnixNano,
          severity: log.severityNumber,
          severityText: log.severityText,
          scope: scope?.name ?? '',
          body: protobufValue(log.body),
          eventName: log.eventName,
          traceId: hex(log.traceId),
          spanId: hex(log.spanId),
          attributes: protobufAttributes(log.attributes),
        })),
      ),
    })),
  ({ resourceLogs = [] }: JsonRequest) =>
    resourceLogs.map(({ resource, scopeLogs = [] }) => ({
      resource: jsonAttributes(resource?.attributes),
      items: scopeLogs.flatMap(({ scope, logRecords = [] }) =>
        logRecords.map((log): OtlpLog => ({
          timeNano: BigInt(log.timeUnixNano ?? 0),
          observedNano: BigInt(log.observedTimeUnixNano ?? 0),
          severity: log.severityNumber ?? 0,
          severityText: String(log.severityText ?? ''),
          scope: String(scope?.name ?? ''),
          body: jsonValue(log.body),
          eventName: String(log.eventName ?? ''),
          traceId: (log.traceId ?? '').toLowerCase(),
          spanId: (log.spanId ?? '').toLowerCase(),
          attributes: jsonAttributes(log.attributes),
        })),
      ),
    })),
)

/** Loggers that send no severity number usually send its name, such as `WARNING` or `Information` */
const levelNamed = (text: string): LogLevel | undefined =>
  LOG_LEVELS.find((level) => text.toLowerCase().startsWith(level))

export const normalizeLogs = normalizer((resource, log: OtlpLog, now): Log | null => {
  const timeMs = nanoToMs(log.timeNano || log.observedNano)
  if (!isAcceptedTime(timeMs, now)) return null
  return {
    ...sourceOf(resource),
    timeMs,
    level: logLevelOf(log.severity) ?? levelNamed(log.severityText) ?? 'info',
    logger: log.scope,
    message: (log.body || log.eventName).slice(0, MAX_VALUE),
    traceId: TRACE_ID.test(log.traceId) ? log.traceId : null,
    spanId: SPAN_ID.test(log.spanId) ? log.spanId : null,
    attributes: cleanAttributes(log.attributes),
  }
})

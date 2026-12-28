import type { Log } from '@vittas/core'
import { LOG_LEVELS, type LogLevel, logLevelOf } from '@vittas/semantics'
import {
  type Attributes,
  jsonAttributes,
  type JsonEnum,
  jsonEnum,
  type JsonKeyValue,
  type JsonResource,
  type JsonValue,
  jsonValue,
  protobufAttributes,
  protobufValue,
} from './attributes'
import { decoder, hex } from './decode'
import { ExportLogsServiceRequestSchema } from './gen/opentelemetry/proto/collector/logs/v1/logs_service_pb'
import { SeverityNumberSchema } from './gen/opentelemetry/proto/logs/v1/logs_pb'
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
  timeUnixNano?: string | number | null
  observedTimeUnixNano?: string | number | null
  severityNumber?: JsonEnum
  severityText?: string | null
  body?: JsonValue | null
  eventName?: string | null
  attributes?: JsonKeyValue[] | null
  traceId?: string | null
  spanId?: string | null
}
type JsonRequest = {
  resourceLogs?:
    | {
        resource?: JsonResource | null
        scopeLogs?: { scope?: { name?: string | null } | null; logRecords?: JsonLog[] | null }[] | null
      }[]
    | null
}

export const decodeLogs = decoder(
  ExportLogsServiceRequestSchema,
  ({ resourceLogs }) =>
    resourceLogs.values().map(({ resource, scopeLogs }) => ({
      resource: protobufAttributes(resource?.attributes),
      items: scopeLogs.values().flatMap(({ scope, logRecords }) =>
        logRecords.values().map((log): OtlpLog => ({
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
  ({ resourceLogs }: JsonRequest) =>
    (resourceLogs ?? []).values().map(({ resource, scopeLogs }) => ({
      resource: jsonAttributes(resource?.attributes),
      items: (scopeLogs ?? []).values().flatMap(({ scope, logRecords }) =>
        (logRecords ?? []).values().map((log): OtlpLog => ({
          timeNano: BigInt(log.timeUnixNano ?? 0),
          observedNano: BigInt(log.observedTimeUnixNano ?? 0),
          severity: jsonEnum(SeverityNumberSchema, log.severityNumber),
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

/** What loggers call the levels, by how the name starts: `WARNING`, `Information`, `ERR`, `EMERGENCY` */
const LEVEL_NAMES: [start: string, level: LogLevel][] = [
  ...LOG_LEVELS.map((level): [string, LogLevel] => [level, level]),
  ['verbose', 'debug'],
  ['notice', 'info'],
  ['err', 'error'],
  ['alert', 'error'],
  ['crit', 'fatal'],
  ['emerg', 'fatal'],
  ['panic', 'fatal'],
]

/** For loggers that send no severity number */
function levelNamed(name: string) {
  const lowerCase = name.toLowerCase()
  return LEVEL_NAMES.find(([start]) => lowerCase.startsWith(start))?.[1]
}

export const normalizeLogs = normalizer(({ source }, log: OtlpLog, now): Log | null => {
  const timeMs = nanoToMs(log.timeNano || log.observedNano)
  if (!isAcceptedTime(timeMs, now)) return null
  return {
    ...source,
    timeMs,
    level: logLevelOf(log.severity) ?? levelNamed(log.severityText) ?? 'info',
    logger: clean(log.scope, MAX_NAME),
    message: clean(log.body || log.eventName),
    traceId: TRACE_ID.test(log.traceId) ? log.traceId : null,
    spanId: SPAN_ID.test(log.spanId) ? log.spanId : null,
    attributes: cleanAttributes(log.attributes),
  }
})

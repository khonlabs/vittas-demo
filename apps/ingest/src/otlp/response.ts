import { create, type DescMessage, type MessageInitShape, toBinary, toJson } from '@bufbuild/protobuf'
import { ExportLogsServiceResponseSchema } from './gen/opentelemetry/proto/collector/logs/v1/logs_service_pb'
import { ExportMetricsServiceResponseSchema } from './gen/opentelemetry/proto/collector/metrics/v1/metrics_service_pb'
import { ExportTraceServiceResponseSchema } from './gen/opentelemetry/proto/collector/trace/v1/trace_service_pb'

export type OtlpFormat = 'protobuf' | 'json'

/** An empty response means everything was accepted. Most SDKs show errorMessage in the log of the user's app. */
const responder =
  <Schema extends DescMessage>(
    schema: Schema,
    partialSuccess: (rejected: bigint) => MessageInitShape<Schema>,
  ) =>
  (format: OtlpFormat, rejected: number) => {
    const message = create(schema, rejected > 0 ? partialSuccess(BigInt(rejected)) : undefined)
    if (format === 'json') return Response.json(toJson(schema, message))
    return new Response(toBinary(schema, message), { headers: { 'content-type': 'application/x-protobuf' } })
  }

export const tracesResponse = responder(ExportTraceServiceResponseSchema, (rejectedSpans) => ({
  partialSuccess: {
    rejectedSpans,
    errorMessage: 'Some spans were not saved because their id or time is invalid',
  },
}))

export const logsResponse = responder(ExportLogsServiceResponseSchema, (rejectedLogRecords) => ({
  partialSuccess: {
    rejectedLogRecords,
    errorMessage: 'Some logs were not saved because their time is invalid',
  },
}))

export const metricsResponse = responder(ExportMetricsServiceResponseSchema, (rejectedDataPoints) => ({
  partialSuccess: {
    rejectedDataPoints,
    errorMessage:
      'Some data points were not saved because their name, time or value is invalid, or because they are the delta of a sum that can go down. Send such a sum with cumulative temporality.',
  },
}))

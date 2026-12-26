import { context, logs, metrics, propagation, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http'
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { CompressionAlgorithm } from '@opentelemetry/otlp-exporter-base'
import type { Resource } from '@opentelemetry/resources'
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs'
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics'
import { AlwaysOnSampler, BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { API_KEY_HEADER, type KnownFramework } from '@vitthas/semantics'
import { Connection, ReportingExporter, type SignalName } from './connection'
import { instrumentLibraries } from './instrumentations'
import { captureLoggers } from './loggers'
import { CleaningLogProcessor } from './logs'
import { apiKeyOf, endpointOf, isSent, type VitthasOptions } from './options'
import { CleaningProcessor } from './processor'
import { describeApp } from './resource'
import { getRuntime, setRuntime } from './runtime'
import { measureRuntime } from './runtime-metrics'
import { warn } from './warn'

const BATCH = {
  /** The first trace should show up as soon as the user tries a request */
  scheduledDelayMillis: 1_000,
  /** Above this, new spans and logs are dropped. Better than using memory without end while the receiver does not answer. */
  maxQueueSize: 8_192,
  maxExportBatchSize: 512,
}
/** Often enough to see a short peak, and rare enough to cost nothing */
const METRICS_INTERVAL_MS = 30_000
const EXPORT_TIMEOUT_MS = 5_000
/** How much longer the app may take to exit in order to send the last data */
const EXIT_TIMEOUT_MS = 2_000
/** Longer text is a payload that slipped in, not a description of the problem */
const MAX_VALUE_LENGTH = 16_384

/** Waiting data has to arrive before the process ends, but the app still decides when it ends */
function flushOnExit(flush: () => Promise<void>) {
  process.once('beforeExit', flush)
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    // Runs before other handlers, so it can see whether the app handles the signal. If not, end the process in place of the default we replaced.
    process.prependOnceListener(signal, async () => {
      const handledByApp = process.listenerCount(signal) > 0
      await flush()
      if (!handledByApp) process.kill(process.pid, signal)
    })
  }
}

type Destination = { connection: Connection; resource: Resource; options: VitthasOptions; apiKey: string }

const exporterSettings = (signal: SignalName, { options, apiKey }: Destination) => ({
  url: endpointOf(signal, options),
  headers: { [API_KEY_HEADER]: apiKey },
  compression: CompressionAlgorithm.GZIP,
  timeoutMillis: EXPORT_TIMEOUT_MS,
})

type Flush = () => Promise<void>
type Flushable = { forceFlush: Flush }

/** Sends everything that is waiting, unless the receiver is not answering anyway */
const flushOf =
  (provider: Flushable, exporter: Flushable & { isFailing: boolean }): Flush =>
  async () => {
    if (exporter.isFailing) return
    await provider.forceFlush()
    await exporter.forceFlush()
  }

function sendTraces(destination: Destination) {
  const inner = new OTLPTraceExporter(exporterSettings('traces', destination))
  const exporter = new ReportingExporter('traces', inner, destination.connection)
  const provider = new TracerProvider({
    // The receiver decides which traces to keep, so the stats count every request
    sampler: new AlwaysOnSampler(),
    resource: destination.resource,
    spanLimits: { attributeValueLengthLimit: MAX_VALUE_LENGTH },
    spanProcessors: [new CleaningProcessor(new BatchSpanProcessor({ exporter, ...BATCH }))],
  })
  return { ownsProvider: trace.setGlobalTracerProvider(provider), flush: flushOf(provider, exporter) }
}

function sendLogs(destination: Destination) {
  const inner = new OTLPLogExporter(exporterSettings('logs', destination))
  const exporter = new ReportingExporter('logs', inner, destination.connection)
  const provider = new LoggerProvider({
    resource: destination.resource,
    logRecordLimits: { attributeValueLengthLimit: MAX_VALUE_LENGTH },
    processors: [new CleaningLogProcessor(new BatchLogRecordProcessor({ exporter, ...BATCH }))],
  })
  logs.setGlobalLoggerProvider(provider)
  captureLoggers()
  return flushOf(provider, exporter)
}

function sendMetrics(destination: Destination) {
  const inner = new OTLPMetricExporter(exporterSettings('metrics', destination))
  const exporter = new ReportingExporter('metrics', inner, destination.connection)
  const reader = new PeriodicExportingMetricReader({
    exporter,
    exportIntervalMillis: METRICS_INTERVAL_MS,
    exportTimeoutMillis: EXPORT_TIMEOUT_MS,
  })
  const provider = new MeterProvider({ resource: destination.resource, readers: [reader] })
  metrics.setGlobalMeterProvider(provider)
  measureRuntime()
  return flushOf(provider, exporter)
}

function startExporting(framework: KnownFramework, apiKey: string, options: VitthasOptions) {
  const connection = new Connection(new URL(endpointOf('traces', options)).origin)
  const destination = { connection, resource: describeApp(framework, options), options, apiKey }
  const { ownsProvider, flush: flushTraces } = sendTraces(destination)
  const flushes = [flushTraces]
  const flush = async () => {
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, EXIT_TIMEOUT_MS).unref())
    await Promise.race([Promise.allSettled(flushes.map((flushOne) => flushOne())), timeout])
  }
  const sendsLogs = ownsProvider && isSent('logs', options)
  if (ownsProvider) {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
    propagation.setGlobalPropagator(new W3CTraceContextPropagator())
    instrumentLibraries()
    if (sendsLogs) flushes.push(sendLogs(destination))
    if (isSent('metrics', options)) flushes.push(sendMetrics(destination))
  } else {
    warn(
      'This app already sets up OpenTelemetry, so only framework steps are added and sent the way you configured',
    )
  }
  setRuntime({ framework, ownsProvider, sendsLogs, layers: options.layers ?? {}, flush })
  flushOnExit(() => {
    connection.close()
    return flush()
  })
}

/** Bun reads `.env` by itself, Node.js has to be told */
const NEEDS_ENV_FILE = process.versions.bun ? '' : ', then start your app with node --env-file=.env'

let warned = false

/**
 * Starts sending traces, logs and metrics. Calling it again does nothing.
 * Measuring must never stop an app from starting, so wrong settings only cause a warning and the app runs unmeasured.
 */
export function start(framework: KnownFramework, options: VitthasOptions = {}) {
  if (getRuntime() || process.env.OTEL_SDK_DISABLED === 'true') return
  const apiKey = apiKeyOf(options)
  if (!apiKey) {
    if (!warned && process.env.NODE_ENV !== 'test') {
      warn(
        `No API key is set, so nothing is sent. Copy the values from the Connect page into .env${NEEDS_ENV_FILE}`,
      )
    }
    warned = true
    return
  }
  try {
    startExporting(framework, apiKey, options)
  } catch (error) {
    warn(
      `Could not start. Your app keeps running without sending anything: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/** Sends waiting data now. Call it before the app exits. */
export const flush = () => getRuntime()?.flush() ?? Promise.resolve()

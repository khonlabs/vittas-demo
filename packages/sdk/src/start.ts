import { context, logs, metrics, propagation, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { CompressionAlgorithm } from '@opentelemetry/otlp-exporter-base'
import { type ISerializer, JsonLogsSerializer, JsonTraceSerializer } from '@opentelemetry/otlp-transformer'
import type { Resource } from '@opentelemetry/resources'
import { BatchLogRecordProcessor, LoggerProvider, type ReadableLogRecord } from '@opentelemetry/sdk-logs'
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics'
import {
  AlwaysOnSampler,
  BatchSpanProcessor,
  type ReadableSpan,
  TracerProvider,
} from '@opentelemetry/sdk-trace'
import { API_KEY_HEADER, type KnownFramework } from '@vitthas/semantics'
import { Connection, ReportingExporter, type SignalName } from './connection'
import { Exemplars, LinkingMeterProvider, LinkingMetricExporter } from './exemplars'
import { instrumentLibraries } from './instrumentations'
import { captureLoggers } from './loggers'
import { CleaningLogProcessor } from './logs'
import { apiKeyOf, endpointOf, isSent, type VitthasOptions } from './options'
import { CleaningProcessor } from './processor'
import { describeApp } from './resource'
import { getRuntime, setRuntime } from './runtime'
import { measureRuntime } from './runtime-metrics'
import { safely } from './safely'
import { type Delivery, sendNow } from './send-now'
import { watchUncaught } from './uncaught'
import { Waiting } from './waiting'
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
function flushOnExit(flush: () => Promise<void>, flushNow: () => void) {
  process.once('beforeExit', flush)
  // After a crash, or when the app gives up with `process.exit(1)`. What it did last says why, so it is worth a short wait.
  process.once('exit', (code) => {
    if (code !== 0) flushNow()
  })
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

/** How to send what is waiting: with the next batch, or at once when the process ends right now */
type Outlet = { flush: Flush; deliveries?: () => Delivery[] }

/** Sends everything that is waiting, unless the receiver is not answering anyway */
const flushOf =
  (provider: Flushable, exporter: Flushable & { isFailing: boolean }): Flush =>
  async () => {
    if (exporter.isFailing) return
    await provider.forceFlush()
    await exporter.forceFlush()
  }

const deliveriesOf =
  <Item>(
    signal: SignalName,
    { options, apiKey, connection }: Destination,
    waiting: Waiting<Item>,
    serializer: ISerializer<Item[], unknown>,
  ) =>
  (): Delivery[] => {
    const { items } = waiting
    const body = items.length > 0 && !connection.isFailing(signal) && serializer.serializeRequest(items)
    if (!body) return []
    const headers = { [API_KEY_HEADER]: apiKey, 'content-type': 'application/json' }
    return [{ url: endpointOf(signal, options), headers, body }]
  }

function sendTraces(destination: Destination): Outlet & { ownsProvider: boolean } {
  const waiting = new Waiting<ReadableSpan>()
  const inner = new OTLPTraceExporter(exporterSettings('traces', destination))
  const exporter = new ReportingExporter('traces', inner, destination.connection, (spans) =>
    waiting.remove(spans),
  )
  const batches = new BatchSpanProcessor({ exporter, ...BATCH })
  const provider = new TracerProvider({
    // The receiver decides which traces to keep, so the stats count every request
    sampler: new AlwaysOnSampler(),
    resource: destination.resource,
    spanLimits: { attributeValueLengthLimit: MAX_VALUE_LENGTH },
    spanProcessors: [new CleaningProcessor(batches, (span) => waiting.add(span))],
  })
  return {
    ownsProvider: trace.setGlobalTracerProvider(provider),
    flush: flushOf(provider, exporter),
    deliveries: deliveriesOf('traces', destination, waiting, JsonTraceSerializer),
  }
}

function sendLogs(destination: Destination): Outlet {
  const waiting = new Waiting<ReadableLogRecord>()
  const inner = new OTLPLogExporter(exporterSettings('logs', destination))
  const exporter = new ReportingExporter('logs', inner, destination.connection, (lines) =>
    waiting.remove(lines),
  )
  const batches = new BatchLogRecordProcessor({ exporter, ...BATCH })
  const provider = new LoggerProvider({
    resource: destination.resource,
    logRecordLimits: { attributeValueLengthLimit: MAX_VALUE_LENGTH },
    processors: [new CleaningLogProcessor(batches, (line) => waiting.add(line))],
  })
  logs.setGlobalLoggerProvider(provider)
  captureLoggers()
  return {
    flush: flushOf(provider, exporter),
    deliveries: deliveriesOf('logs', destination, waiting, JsonLogsSerializer),
  }
}

function sendMetrics(destination: Destination): Outlet {
  const exemplars = new Exemplars()
  const inner = new LinkingMetricExporter(exporterSettings('metrics', destination), exemplars)
  const exporter = new ReportingExporter('metrics', inner, destination.connection)
  const reader = new PeriodicExportingMetricReader({
    exporter,
    exportIntervalMillis: METRICS_INTERVAL_MS,
    exportTimeoutMillis: EXPORT_TIMEOUT_MS,
  })
  const provider = new LinkingMeterProvider({ resource: destination.resource, readers: [reader] }, exemplars)
  metrics.setGlobalMeterProvider(provider)
  measureRuntime()
  return { flush: flushOf(provider, exporter) }
}

function startExporting(framework: KnownFramework, apiKey: string, options: VitthasOptions) {
  const connection = new Connection(new URL(endpointOf('traces', options)).origin)
  const destination = { connection, resource: describeApp(framework, options), options, apiKey }
  const { ownsProvider, ...traces } = sendTraces(destination)
  const outlets: Outlet[] = [traces]
  const flush = async () => {
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, EXIT_TIMEOUT_MS).unref())
    await Promise.race([Promise.allSettled(outlets.map((outlet) => outlet.flush())), timeout])
  }
  const flushNow = () =>
    safely(() =>
      sendNow(
        outlets.flatMap(({ deliveries }) => deliveries?.() ?? []),
        EXIT_TIMEOUT_MS,
      ),
    )
  const sendsLogs = ownsProvider && isSent('logs', options)
  if (ownsProvider) {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
    propagation.setGlobalPropagator(new W3CTraceContextPropagator())
    instrumentLibraries()
    if (sendsLogs) outlets.push(sendLogs(destination))
    if (isSent('metrics', options)) outlets.push(sendMetrics(destination))
    watchUncaught()
  } else {
    warn(
      'This app already sets up OpenTelemetry, so only framework steps are added and sent the way you configured',
    )
  }
  setRuntime({ framework, ownsProvider, sendsLogs, layers: options.layers ?? {}, flush })
  flushOnExit(() => {
    connection.close()
    return flush()
  }, flushNow)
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

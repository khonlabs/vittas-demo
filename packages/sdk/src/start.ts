import { context, logs, metrics, propagation, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { type ISerializer, JsonLogsSerializer, JsonTraceSerializer } from '@opentelemetry/otlp-transformer'
import type { Resource } from '@opentelemetry/resources'
import { LoggerProvider, type ReadableLogRecord } from '@opentelemetry/sdk-logs'
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics'
import { AlwaysOnSampler, type ReadableSpan, TracerProvider } from '@opentelemetry/sdk-trace'
import type { KnownFramework } from '@vittas/semantics'
import { Batches } from './batches'
import { Connection, type SignalName } from './connection'
import { Exemplars, LinkingMeterProvider, LinkingMetricExporter } from './exemplars'
import { instrumentLibraries } from './instrumentations'
import { captureLoggers } from './loggers'
import { CleaningLogProcessor } from './logs'
import { apiKeyOf, endpointOf, isSent, type VittasOptions } from './options'
import { Outbox } from './outbox'
import { CleaningProcessor } from './processor'
import { describeApp } from './resource'
import { getRuntime, setRuntime } from './runtime'
import { measureRuntime } from './runtime-metrics'
import { safely } from './safely'
import { type Delivery, sendNow } from './send-now'
import { watchUncaught } from './uncaught'
import { warn } from './warn'

/** Often enough to see a short peak, and rare enough to cost nothing */
const METRICS_INTERVAL_MS = 30_000
/** How much longer the app may take to exit in order to send the last data */
const EXIT_TIMEOUT_MS = 2_000
/** Longer text is a payload that slipped in, not a description of the problem */
const MAX_VALUE_LENGTH = 16_384

/** Waiting data has to arrive before the process ends, but the app still decides when it ends. `flush` says whether it arrived in time. */
function flushOnExit(flush: () => Promise<boolean>, flushNow: () => void) {
  let isStopping = false
  /** The app waited once, and that is enough */
  let isLate = false
  const flushOnce = async () => {
    if (!isLate) isLate = !(await flush())
  }
  process.once('beforeExit', flushOnce)
  // After a crash, or when the app gives up with `process.exit(1)`, what it did last says why, so it is worth a short wait.
  // A server that was told to stop often calls `process.exit(0)` before its last requests have arrived.
  process.once('exit', (code) => {
    if (!isLate && (code !== 0 || isStopping)) flushNow()
  })
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    // Runs before other handlers, so it can see whether the app handles the signal. If not, end the process in place of the default we replaced.
    process.prependOnceListener(signal, async () => {
      isStopping = true
      const handledByApp = process.listenerCount(signal) > 0
      await flushOnce()
      if (!handledByApp) process.kill(process.pid, signal)
    })
  }
}

type Destination = { connection: Connection; resource: Resource; options: VittasOptions; apiKey: string }

/** How to send what is waiting: with the next batch, or at once when the process ends right now */
type Outlet = { flush: () => Promise<void>; deliveries: () => Delivery[] }

const outboxOf = (signal: SignalName, { options, apiKey, connection }: Destination) =>
  new Outbox(signal, endpointOf(signal, options), apiKey, connection)

/** Sends steps or log lines in batches. When Vittas is not answering anyway, nothing waits for it. */
function batchesOf<Item>(
  signal: SignalName,
  destination: Destination,
  serializer: ISerializer<Item[], unknown>,
) {
  const outbox = outboxOf(signal, destination)
  const batches = new Batches<Item>(outbox, (items) => serializer.serializeRequest(items))
  const outlet: Outlet = {
    async flush() {
      if (outbox.isFailing) return
      batches.post()
      await outbox.flush()
    },
    deliveries() {
      if (outbox.isFailing) return []
      const last = batches.serializeLast()
      return last ? [...outbox.waiting, outbox.deliveryOf(last)] : outbox.waiting
    },
  }
  return { batches, outlet }
}

function sendTraces(destination: Destination) {
  const { batches, outlet } = batchesOf<ReadableSpan>('traces', destination, JsonTraceSerializer)
  const provider = new TracerProvider({
    // The receiver decides which traces to keep, so the stats count every request
    sampler: new AlwaysOnSampler(),
    resource: destination.resource,
    spanLimits: { attributeValueLengthLimit: MAX_VALUE_LENGTH },
    spanProcessors: [new CleaningProcessor(batches)],
  })
  return { ownsProvider: trace.setGlobalTracerProvider(provider), outlet }
}

function sendLogs(destination: Destination) {
  const { batches, outlet } = batchesOf<ReadableLogRecord>('logs', destination, JsonLogsSerializer)
  const provider = new LoggerProvider({
    resource: destination.resource,
    logRecordLimits: { attributeValueLengthLimit: MAX_VALUE_LENGTH },
    processors: [new CleaningLogProcessor(batches)],
  })
  logs.setGlobalLoggerProvider(provider)
  captureLoggers()
  return outlet
}

function sendMetrics(destination: Destination): Outlet {
  const outbox = outboxOf('metrics', destination)
  const exemplars = new Exemplars()
  const reader = new PeriodicExportingMetricReader({
    exporter: new LinkingMetricExporter(outbox, exemplars),
    exportIntervalMillis: METRICS_INTERVAL_MS,
  })
  const provider = new LinkingMeterProvider({ resource: destination.resource, readers: [reader] }, exemplars)
  metrics.setGlobalMeterProvider(provider)
  measureRuntime()
  return {
    async flush() {
      if (!outbox.isFailing) await provider.forceFlush()
    },
    deliveries: () => (outbox.isFailing ? [] : outbox.waiting),
  }
}

function startExporting(framework: KnownFramework, apiKey: string, options: VittasOptions) {
  const connection = new Connection(new URL(endpointOf('traces', options)).origin)
  const destination = { connection, resource: describeApp(framework, options), options, apiKey }
  const { ownsProvider, outlet } = sendTraces(destination)
  const outlets: Outlet[] = [outlet]
  const flush = async () => {
    const { promise: timeout, resolve } = Promise.withResolvers<boolean>()
    // Also what keeps the process alive, because sending does not
    const timer = setTimeout(resolve, EXIT_TIMEOUT_MS, false)
    const sent = Promise.allSettled(outlets.map((outlet) => outlet.flush())).then(() => true)
    const isInTime = await Promise.race([sent, timeout])
    clearTimeout(timer)
    return isInTime
  }
  const flushNow = () =>
    safely(() =>
      sendNow(
        outlets.flatMap(({ deliveries }) => deliveries()),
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
  flushOnExit(flush, flushNow)
}

/** Bun reads `.env` by itself, Node.js has to be told */
const NEEDS_ENV_FILE = process.versions.bun ? '' : ', then start your app with node --env-file=.env'

let warned = false

function warnWithoutKey() {
  if (!warned && process.env.NODE_ENV !== 'test')
    warn(
      `No API key is set, so nothing is sent. Copy the values from the Connect page into .env${NEEDS_ENV_FILE}`,
    )
  warned = true
}

/**
 * Starts sending traces, logs and metrics. Calling it again does nothing.
 * Measuring must never stop an app from starting, so wrong settings only cause a warning and the app runs unmeasured.
 */
export function start(framework: KnownFramework, options: VittasOptions = {}) {
  if (getRuntime() || process.env.OTEL_SDK_DISABLED === 'true') return
  try {
    const apiKey = apiKeyOf(options)
    if (apiKey) startExporting(framework, apiKey, options)
    else warnWithoutKey()
  } catch (error) {
    warn(
      `Could not start. Your app keeps running without sending anything: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/** Sends waiting data now. Call it before the app exits. */
export async function flush(): Promise<void> {
  await getRuntime()?.flush()
}

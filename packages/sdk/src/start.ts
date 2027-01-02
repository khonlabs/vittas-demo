import { clearTimeout, setTimeout } from 'node:timers'
import { type Attributes, createNoopMeter } from '@opentelemetry/api'
import { type ISerializer, JsonLogsSerializer, JsonTraceSerializer } from '@opentelemetry/otlp-transformer'
import type { Resource } from '@opentelemetry/resources'
import { LoggerProvider, type ReadableLogRecord } from '@opentelemetry/sdk-logs'
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics'
import { type ReadableSpan, TracerProvider } from '@opentelemetry/sdk-trace'
import { type KnownFramework, SDK_VERSION } from '@vittas/semantics'
import { Batches, type Packing } from './batches'
import { traceBunClients } from './bun-clients'
import { Connection, type SignalName } from './connection'
import { traceDrivers } from './drivers'
import { Exemplars, LinkingMeterProvider, LinkingMetricExporter } from './exemplars'
import { loadLibraries, traceLibraries } from './libraries'
import { captureLoggers } from './loggers'
import { CleaningLogProcessor } from './logs'
import { traceNodeAnswers } from './node-answers'
import { traceNodeRequests } from './node-requests'
import { offerProviders } from './offer'
import { apiKeyOf, endpointOf, isSent, type VittasOptions } from './options'
import { learnOrigins, learnOriginsNow, originalStack } from './original-frames'
import { Outbox } from './outbox'
import { linkAfterApp, traceOutgoingRequests } from './outgoing-requests'
import { flushAtEnd } from './process-end'
import { CleaningProcessor } from './processor'
import { recordEverything } from './propagation'
import { describeApp } from './resource'
import { type FrameworkRules, getRuntime, SCOPE, setRuntime } from './runtime'
import { measureRuntime } from './runtime-metrics'
import { safely } from './safely'
import { sendNow } from './send-now'
import { type Delivery, targetOf } from './transport'
import { watchUncaught } from './uncaught'
import { warn } from './warn'

/** Often enough to see a short peak, and rare enough to cost nothing */
const METRICS_INTERVAL_MS = 30_000
/** A gauge that never answers must not hold up the others */
const GAUGE_TIMEOUT_MS = 1_000
/** How much longer the app may take to exit in order to send the last data */
const EXIT_TIMEOUT_MS = 2_000
const STACK = 'exception.stacktrace'
/** Longer text is a payload that slipped in, not a description of the problem */
const MAX_VALUE_LENGTH = 16_384

type Destination = { connection: Connection; resource: Resource; options: VittasOptions; apiKey: string }

/** How to send what is waiting: with the next batch, or at once when the process ends right now */
type Outlet = { flush: () => Promise<void>; deliveries: () => Delivery[] }

const outboxOf = (signal: SignalName, { options, apiKey, connection }: Destination) =>
  new Outbox(signal, targetOf(signal, endpointOf(signal, options), apiKey), connection)

/** An error is sent with its places in the code that the app is written in, which takes a while to look up the first time */
function packingOf<Item>(
  serializer: ISerializer<Item[], unknown>,
  attributesOf: (item: Item) => (Attributes | undefined)[],
): Packing<Item> {
  const withStack = (items: Item[]) =>
    items.flatMap(attributesOf).filter((attributes) => attributes?.[STACK] !== undefined) as Attributes[]
  const stacksIn = (items: Item[]) => withStack(items).map((attributes) => String(attributes[STACK]))
  return {
    prepare: (items) => safely(() => learnOrigins(stacksIn(items))),
    prepareNow: (items) => safely(() => learnOriginsNow(stacksIn(items))),
    serialize(items) {
      for (const attributes of withStack(items))
        safely(() => (attributes[STACK] = originalStack(String(attributes[STACK]))))
      return serializer.serializeRequest(items)
    },
  }
}

/** Sends steps or log lines in batches. When Vittas is not answering anyway, nothing waits for it. */
function batchesOf<Item>(
  signal: SignalName,
  destination: Destination,
  serializer: ISerializer<Item[], unknown>,
  attributesOf: (item: Item) => (Attributes | undefined)[],
) {
  const outbox = outboxOf(signal, destination)
  const batches = new Batches<Item>(outbox, packingOf(serializer, attributesOf))
  const outlet: Outlet = {
    async flush() {
      if (outbox.isAway) return
      await batches.postAll()
      await outbox.flush()
    },
    deliveries() {
      if (outbox.isAway) return []
      const last = batches.serializeLast()
      return last ? [...outbox.waiting, outbox.deliveryOf(last)] : outbox.waiting
    },
  }
  return { batches, outlet }
}

function sendTraces(destination: Destination) {
  const { batches, outlet } = batchesOf<ReadableSpan>('traces', destination, JsonTraceSerializer, (span) =>
    span.events.map(({ attributes }) => attributes),
  )
  const processor = new CleaningProcessor(batches)
  const provider = new TracerProvider({
    sampler: recordEverything,
    resource: destination.resource,
    spanLimits: { attributeValueLengthLimit: MAX_VALUE_LENGTH },
    spanProcessors: [processor],
  })
  const outletOfAll: Outlet = {
    flush() {
      processor.releaseAll()
      return outlet.flush()
    },
    deliveries() {
      processor.releaseAll()
      return outlet.deliveries()
    },
  }
  return { provider, outlet: outletOfAll }
}

function sendLogs(destination: Destination) {
  const { batches, outlet } = batchesOf<ReadableLogRecord>(
    'logs',
    destination,
    JsonLogsSerializer,
    (record) => [record.attributes as Attributes],
  )
  const provider = new LoggerProvider({
    resource: destination.resource,
    logRecordLimits: { attributeValueLengthLimit: MAX_VALUE_LENGTH },
    processors: [new CleaningLogProcessor(batches)],
  })
  return { provider, outlet }
}

function sendMetrics(destination: Destination) {
  const outbox = outboxOf('metrics', destination)
  const exemplars = new Exemplars()
  const reader = new PeriodicExportingMetricReader({
    exporter: new LinkingMetricExporter(outbox, exemplars),
    exportIntervalMillis: METRICS_INTERVAL_MS,
    exportTimeoutMillis: GAUGE_TIMEOUT_MS,
  })
  const provider = new LinkingMeterProvider({ resource: destination.resource, readers: [reader] }, exemplars)
  const outlet: Outlet = {
    async flush() {
      if (!outbox.isAway) await provider.forceFlush()
    },
    deliveries: () => (outbox.isAway ? [] : outbox.waiting),
  }
  return { provider, outlet }
}

/** Sends everything that is waiting, for as long as an app that ends may be kept waiting */
async function flushAll(connection: Connection, outlets: Outlet[]) {
  if (connection.isSilent) return
  // Also what keeps the process alive, because sending does not
  const timer = setTimeout(() => connection.becameSilent(), EXIT_TIMEOUT_MS)
  await Promise.race([Promise.allSettled(outlets.map((outlet) => outlet.flush())), connection.silence])
  clearTimeout(timer)
}

/** Everything that can fail because of a wrong setting is in here, and nothing of the app has been touched when it does */
function connect(
  framework: KnownFramework,
  apiKey: string,
  options: VittasOptions,
  rules: FrameworkRules | undefined,
) {
  const connection = new Connection(new URL(endpointOf('traces', options)).origin)
  const destination = { connection, resource: describeApp(framework, options), options, apiKey }
  const traces = sendTraces(destination)
  const logs = isSent('logs', options) ? sendLogs(destination) : undefined
  const metrics = isSent('metrics', options) ? sendMetrics(destination) : undefined
  const outlets = [traces, logs, metrics].flatMap((signal) => signal?.outlet ?? [])
  return {
    runtime: {
      tracer: traces.provider.getTracer(SCOPE, SDK_VERSION),
      meter: metrics?.provider.getMeter(SCOPE, SDK_VERSION) ?? createNoopMeter(),
      loggerOf: logs && ((name: string) => logs.provider.getLogger(name)),
      framework,
      layers: options.layers ?? {},
      rules,
      offer: () => offerProviders(traces.provider, logs?.provider, metrics?.provider),
      flush: () => flushAll(connection, outlets),
    },
    flushNow: () => {
      const deliveries = outlets.flatMap(({ deliveries }) => deliveries())
      if (!connection.isSilent) sendNow(deliveries, EXIT_TIMEOUT_MS)
    },
  }
}

/** Bun and Next.js read `.env` by themselves, Node.js has to be told */
const readsEnvFile = (framework: KnownFramework) => Boolean(process.versions.bun) || framework === 'nextjs'

let warned = false

function warnWithoutKey(framework: KnownFramework) {
  if (!warned && process.env.NODE_ENV !== 'test')
    warn(
      `No API key is set, so nothing is sent. Copy the values from the Connect page into .env${readsEnvFile(framework) ? '' : ', then start your app with node --env-file=.env'}`,
    )
  warned = true
}

function connectOrWarn(framework: KnownFramework, options: VittasOptions, rules: FrameworkRules | undefined) {
  // Every test file in Jest is an app of its own on the same Node.js, so each one would measure the requests of all others too
  if (process.env.OTEL_SDK_DISABLED === 'true' || process.env.JEST_WORKER_ID) return undefined
  try {
    const apiKey = apiKeyOf(options)
    if (apiKey) return connect(framework, apiKey, options, rules)
    warnWithoutKey(framework)
  } catch (error) {
    warn(
      `Could not start. Your app keeps running without sending anything: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  return undefined
}

/**
 * Starts sending traces, logs and metrics. Calling it again does nothing.
 * Measuring must never stop an app from starting, so wrong settings only cause a warning and the app runs unmeasured.
 * Libraries of the app that use OpenTelemetry send through the SDK only after `offer()`.
 */
export function startAlone(framework: KnownFramework, options: VittasOptions = {}, rules?: FrameworkRules) {
  if (getRuntime()) return
  const connected = connectOrWarn(framework, options, rules)
  if (!connected) return
  const { runtime, flushNow } = connected
  setRuntime(runtime)
  const parts = [
    traceLibraries,
    traceNodeRequests,
    traceNodeAnswers,
    traceOutgoingRequests,
    traceDrivers,
    traceBunClients,
    ...(runtime.loggerOf ? [captureLoggers] : []),
    ...(isSent('metrics', options) ? [measureRuntime] : []),
    watchUncaught,
    () => flushAtEnd(runtime.flush, flushNow),
  ]
  // Each one stands alone, so one that does not work here only costs what it would have measured
  for (const part of parts) safely(part)
}

/**
 * Lets the libraries of the app that use OpenTelemetry send through the SDK, unless the app has set it up for itself.
 * The app has done that by now, so this is also the time for everything that has to come after it.
 */
export function offer() {
  const runtime = getRuntime()
  if (runtime) for (const part of [runtime.offer, linkAfterApp, loadLibraries]) safely(part)
}

/** For frameworks that take the SDK when the app is made, by when an app with its own OpenTelemetry has set it up */
export function start(framework: KnownFramework, options?: VittasOptions) {
  startAlone(framework, options)
  offer()
}

/** Sends waiting data now. Call it before the app exits. */
export async function flush(): Promise<void> {
  await getRuntime()?.flush()
}

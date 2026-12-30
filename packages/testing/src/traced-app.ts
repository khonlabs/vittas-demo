import { dirname, join } from 'node:path'
import { inferLayer, type SpanKind } from '@vittas/core'
import { API_KEY_HEADER, FW } from '@vittas/semantics'

type Attributes = Record<string, string>
type Encoded = { key: string; value: Record<string, unknown> }[]

export type CollectedSpan = {
  traceId: string
  id: string
  parentId: string | undefined
  name: string
  kind: SpanKind
  layer: string
  native: string
  durationMs: number
  failed: boolean
  statusMessage: string
  attributes: Attributes
  exceptions: Attributes[]
  resource: Attributes
  startNano: bigint
}

export type CollectedLog = {
  traceId: string
  spanId: string
  level: string
  message: string
  logger: string
  attributes: Attributes
  resource: Attributes
}

export type CollectedMetric = {
  name: string
  unit: string
  attributes: Attributes
  /** The sum of a histogram */
  value: number
  exemplars: { value: number; traceId: string; spanId: string }[]
  resource: Attributes
}

const KINDS: SpanKind[] = ['internal', 'internal', 'server', 'client', 'producer', 'consumer']

const decode = (attributes: Encoded = []): Attributes =>
  Object.fromEntries(attributes.map(({ key, value }) => [key, String(Object.values(value)[0])]))

/** The parts of OTLP JSON that the tests read */
type FromResource = { resource: { attributes: Encoded } }
type SpansPayload = { resourceSpans: (FromResource & { scopeSpans: { spans: EncodedSpan[] }[] })[] }
type LogsPayload = {
  resourceLogs: (FromResource & { scopeLogs: { scope: { name: string }; logRecords: EncodedLog[] }[] })[]
}
type MetricsPayload = {
  resourceMetrics: (FromResource & { scopeMetrics: { metrics: EncodedMetric[] }[] })[]
}
type EncodedSpan = {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  kind: number
  startTimeUnixNano: string
  endTimeUnixNano: string
  attributes?: Encoded
  status?: { code?: number; message?: string }
  events?: { name: string; attributes?: Encoded }[]
}

type EncodedLog = {
  traceId?: string
  spanId?: string
  severityText: string
  body: { stringValue: string }
  attributes?: Encoded
}
type EncodedPoints = {
  dataPoints: {
    attributes?: Encoded
    asInt?: number
    asDouble?: number
    sum?: number
    exemplars?: { asDouble: number; traceId: string; spanId: string }[]
  }[]
}
type EncodedMetric = {
  name: string
  unit: string
  gauge?: EncodedPoints
  sum?: EncodedPoints
  histogram?: EncodedPoints
}

function decodeSpans(payload: SpansPayload): CollectedSpan[] {
  return payload.resourceSpans.flatMap(({ resource, scopeSpans }) =>
    scopeSpans.flatMap(({ spans }) =>
      spans.map((span): CollectedSpan => {
        const attributes = decode(span.attributes)
        const kind = KINDS[span.kind] ?? 'internal'
        const startNano = BigInt(span.startTimeUnixNano)
        return {
          traceId: span.traceId,
          id: span.spanId,
          parentId: span.parentSpanId || undefined,
          name: span.name,
          kind,
          layer: inferLayer(kind, attributes),
          native: attributes[FW.native] ?? '',
          durationMs: Number(BigInt(span.endTimeUnixNano) - startNano) / 1e6,
          failed: span.status?.code === 2,
          statusMessage: span.status?.message ?? '',
          attributes,
          exceptions: (span.events ?? [])
            .filter((event) => event.name === 'exception')
            .map((event) => decode(event.attributes)),
          resource: decode(resource.attributes),
          startNano,
        }
      }),
    ),
  )
}

const decodeLogs = (payload: LogsPayload): CollectedLog[] =>
  payload.resourceLogs.flatMap(({ resource, scopeLogs }) =>
    scopeLogs.flatMap(({ scope, logRecords }) =>
      logRecords.map((record) => ({
        traceId: record.traceId ?? '',
        spanId: record.spanId ?? '',
        level: record.severityText,
        message: record.body.stringValue,
        logger: scope.name,
        attributes: decode(record.attributes),
        resource: decode(resource.attributes),
      })),
    ),
  )

const decodeMetrics = (payload: MetricsPayload): CollectedMetric[] =>
  payload.resourceMetrics.flatMap(({ resource, scopeMetrics }) =>
    scopeMetrics.flatMap(({ metrics }) =>
      metrics.flatMap(({ name, unit, gauge, sum, histogram }) =>
        (gauge ?? sum ?? histogram)!.dataPoints.map((point) => ({
          name,
          unit,
          attributes: decode(point.attributes),
          value: Number(point.asInt ?? point.asDouble ?? point.sum),
          exemplars: (point.exemplars ?? []).map(({ asDouble, traceId, spanId }) => ({
            value: asDouble,
            traceId,
            spanId,
          })),
          resource: decode(resource.attributes),
        })),
      ),
    ),
  )

/** An OTLP receiver inside the test process. Answers 401 for a wrong key and counts the same bytes once, like the real one. */
function startCollector(apiKey: string) {
  const spans: CollectedSpan[] = []
  const logs: CollectedLog[] = []
  const metrics: CollectedMetric[] = []
  const receive: Record<string, (payload: never) => void> = {
    '/v1/traces': (payload: SpansPayload) => spans.push(...decodeSpans(payload)),
    '/v1/logs': (payload: LogsPayload) => logs.push(...decodeLogs(payload)),
    '/v1/metrics': (payload: MetricsPayload) => metrics.push(...decodeMetrics(payload)),
  }
  const received = new Set<string>()
  const waiting = new Set<() => void>()
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (request.headers.get(API_KEY_HEADER) !== apiKey) return new Response(null, { status: 401 })
      const body = new Uint8Array(await request.arrayBuffer())
      const json = request.headers.get('content-encoding') === 'gzip' ? Bun.gunzipSync(body) : body
      const text = new TextDecoder().decode(json)
      if (received.has(text)) return Response.json({})
      received.add(text)
      receive[new URL(request.url).pathname]?.(JSON.parse(text) as never)
      for (const check of waiting) check()
      return Response.json({})
    },
  })
  return {
    url: `http://localhost:${server.port}`,
    spans,
    logs,
    metrics,
    /** Everything that `find` picks. Waits until there is at least one. */
    waitFor<T>(find: (spans: CollectedSpan[]) => T[] | undefined, timeoutMs = 10_000) {
      const { promise, resolve, reject } = Promise.withResolvers<T[]>()
      const check = () => {
        const found = find(spans)
        if (!found?.length) return
        waiting.delete(check)
        clearTimeout(timer)
        resolve(found)
      }
      const timer = setTimeout(() => reject(new Error('The expected data never arrived')), timeoutMs)
      waiting.add(check)
      check()
      return promise
    },
    stop: () => server.stop(true),
  }
}

/** One trace as text that shows order and nesting at a glance, with `layer name` on each line */
export function outline(spans: CollectedSpan[]) {
  const ids = new Set(spans.map((span) => span.id))
  const childrenOf = Map.groupBy(spans, (span) => (ids.has(span.parentId ?? '') ? span.parentId : undefined))
  const lines = (parent: string | undefined, depth: number): string[] =>
    (childrenOf.get(parent) ?? [])
      .toSorted((a, b) => Number(a.startNano - b.startNano))
      .flatMap((span) => [`${'  '.repeat(depth)}${span.layer} ${span.name}`, ...lines(span.id, depth + 1)])
  return lines(undefined, 0)
}

/** These steps are only sent when they take 1 ms or longer, so they may or may not appear */
const BY_CHANCE =
  /^ +(?:pipe (?:\w+Parser|param \w+|read request|parse body|validate request)|middleware (?:\w+ hook|middleware on \S+)|request (?:write response|load route))$/

/** The steps of a trace that are there every time, however slow the machine is */
export const always = (lines: string[]) => lines.filter((line) => !BY_CHANCE.test(line))

type LaunchOptions = {
  runtime?: 'bun' | 'node'
  env?: Record<string, string>
}

/** How to start an app that has a command of its own. It listens on `PORT` too. */
type AppCommand = {
  command: string[]
  cwd: string
  /** What it prints when it is ready */
  ready: RegExp
  env?: Record<string, string>
}

/** Node.js cannot read the TypeScript of packages in this repository, so bundle it into one file and leave libraries out */
async function bundle(file: string) {
  const { outputs } = await Bun.build({
    entrypoints: [file],
    outdir: join(dirname(file), '.built'),
    naming: '[name].mjs',
    target: 'node',
    plugins: [
      {
        name: 'external-libraries',
        setup: (build) =>
          void build.onResolve({ filter: /^[^./]/ }, ({ path }) =>
            path.startsWith('@vittas/') ? undefined : { path, external: true },
          ),
      },
    ],
  })
  return outputs[0]!.path
}

const bundles = new Map<string, Promise<string>>()

/** Tests start apps at the same time. Bundling again would empty the file that another app is about to read. */
function buildForNode(file: string) {
  const built = bundles.get(file) ?? bundle(file)
  bundles.set(file, built)
  return built
}

const API_KEY = 'test-key'

/** Below the ports that the system gives to `port: 0`, or another server could take one before the app opens it */
let nextPort = 20_000 + Math.floor(Math.random() * 10_000)

/** A port that is free right now */
export async function freePort(): Promise<string> {
  const port = nextPort++
  try {
    await Bun.serve({ port, fetch: () => new Response() }).stop(true)
    return String(port)
  } catch {
    return freePort()
  }
}

/** The whole line, because an app that fails to start prints its own source, with this word in it */
const READY = /^listening$/m

/** A sample app that is one file in the `tests/` folder of a package */
const commandOf = async (file: string, { runtime = 'bun', env }: LaunchOptions): Promise<AppCommand> => ({
  command: [runtime, runtime === 'node' ? await buildForNode(file) : file],
  // The package folder, like a real app, because Bun reads the decorator settings from the tsconfig in the working folder
  cwd: join(dirname(file), '..'),
  ready: READY,
  env,
})

/** Starts a sample app as a separate process, because the SDK patches modules of the whole process and starts only once */
async function spawnTracedApp({ command, cwd, ready: isReady, env }: AppCommand) {
  const collector = startCollector(API_KEY)
  const port = await freePort()
  const app = Bun.spawn(command, {
    cwd,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: port,
      OTEL_SERVICE_NAME: 'fixture',
      OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
      OTEL_EXPORTER_OTLP_HEADERS: `${API_KEY_HEADER}=${API_KEY}`,
      ...env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  let logs = ''
  const ready = Promise.withResolvers<void>()
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) {
      logs += decoder.decode(chunk, { stream: true })
      if (isReady.test(logs)) ready.resolve()
    }
  }
  const drained = Promise.all([read(app.stdout), read(app.stderr)])
  void drained.then(() => ready.reject(new Error(`The app exited before it was ready\n${logs}`)))
  // An app that is meant to end is never ready
  ready.promise.catch(() => {})
  return {
    app,
    collector,
    drained,
    ready: ready.promise,
    url: `http://localhost:${port}`,
    get logs() {
      return logs
    },
  }
}

/** How many bytes of a request and of its answer the request span has. Undefined when it doesn't say. */
export function sizesOf({ spans }: { spans: CollectedSpan[] }) {
  const { attributes } = spans.find((span) => span.kind === 'server')!
  return ['http.request.body.size', 'http.response.body.size'].map((name) => {
    const size = attributes[name]
    return size === undefined ? undefined : Number(size)
  })
}

/** Runs a sample app until it ends by itself, such as one that crashes */
export async function runTracedApp(file: string, options: LaunchOptions = {}) {
  const started = await spawnTracedApp(await commandOf(file, options))
  const code = await started.app.exited
  await started.drained
  await started.collector.stop()
  return { code, logs: started.logs, collector: started.collector }
}

/** Runs a sample app that listens on `PORT` and prints `listening` when ready */
export const launchTracedApp = async (file: string, options: LaunchOptions = {}) =>
  launchTracedCommand(await commandOf(file, options))

/** Runs an app that a framework starts, such as with `next start` */
export async function launchTracedCommand(command: AppCommand) {
  const started = await spawnTracedApp(command)
  const { app, collector, drained, ready, url } = started
  await ready

  return {
    url,
    collector,
    get logs() {
      return started.logs
    },
    /** Calls the app once and waits for the trace of that request */
    async request(path: string, init?: RequestInit) {
      const headers = new Headers(init?.headers)
      const traceId = headers.get('traceparent')?.split('-')[1] ?? crypto.randomUUID().replaceAll('-', '')
      if (!headers.has('traceparent')) headers.set('traceparent', `00-${traceId}-00f067aa0ba902b7-01`)
      const response = await fetch(url + path, { ...init, headers })
      const body = await response.text()
      const spans = await collector.waitFor((all) => {
        const trace = all.filter((span) => span.traceId === traceId)
        return trace.some((span) => span.layer === 'request' && span.kind === 'server') ? trace : undefined
      })
      return { status: response.status, body, spans, outline: outline(spans) }
    },
    /** Stops it with a signal and waits for the process to exit */
    async stop(signal: NodeJS.Signals = 'SIGTERM') {
      app.kill(signal)
      await app.exited
      await drained
      return app.signalCode ?? app.exitCode
    },
    async [Symbol.asyncDispose]() {
      app.kill('SIGKILL')
      await app.exited
      await collector.stop()
    },
  }
}

export type TracedApp = Awaited<ReturnType<typeof launchTracedApp>>

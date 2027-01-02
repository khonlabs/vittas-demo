import { expect, test } from 'bun:test'
import type { ClickHouse, TelemetryRows } from '@vittas/clickhouse'
import type { SamplingPolicy } from '@vittas/contracts'
import type { Log, MetricPoint, Span } from '@vittas/core'
import { createLogger } from '@vittas/runtime'
import { startPipeline } from './pipeline'

const idOf = (n: number) => n.toString(16).padStart(16, '0')
const span = (trace: string, id: number, parent: number | null, patch: Partial<Span> = {}): Span => ({
  traceId: trace.repeat(32),
  spanId: idOf(id),
  parentSpanId: parent === null ? null : idOf(parent),
  hasRemoteParent: false,
  instance: '',
  name: 'GET /',
  kind: parent === null ? 'server' : 'internal',
  startMs: 0,
  durationMs: 1,
  service: 'api',
  serviceVersion: '',
  environment: 'default',
  framework: '',
  layer: parent === null ? 'request' : 'provider',
  native: '',
  failed: false,
  statusMessage: '',
  attributes: {},
  exceptions: [],
  ...patch,
})

function setup(policy: Partial<SamplingPolicy> = {}, maxBytes = 1024 ** 3) {
  const written: TelemetryRows = {
    requests: [],
    spans: [],
    exceptions: [],
    logs: [],
    metric_points: [],
  }
  let online = true
  const insertLines: ClickHouse['insertLines'] = async (table, lines) => {
    if (!online) throw new TypeError('Cannot connect')
    for (const line of lines) written[table].push(JSON.parse(line) as never)
  }
  const errors: string[] = []
  const quiet = () => {}
  const pipeline = startPipeline({
    clickhouse: { insertLines },
    log: { ...createLogger('test'), info: quiet, warn: quiet, error: (message) => errors.push(message) },
    policyOf: () => ({ keepErrors: true, slowMs: 500, baselinePercent: 100, ...policy }),
    waits: { idleMs: 1, serviceWaitMs: 1, maxAgeMs: 1_000 },
    maxBytes,
  })
  const setOnline = (value: boolean) => {
    online = value
  }
  return { pipeline, written, errors, setOnline }
}
/** Long enough for a complete trace to be decided and written */
const settle = () => Bun.sleep(1_100)

test('an unusually large or deep trace does not lose other traces', async () => {
  const { pipeline, written, errors } = setup()
  const [REQUESTS, SIZE] = [3, 50_000]
  const send = (trace: string, parentOf: (id: number) => number) => {
    for (let sent = 0; sent < REQUESTS; sent++) {
      const ids = Array.from({ length: SIZE }, (_, i) => sent * SIZE + i + 1)
      pipeline.acceptSpans(
        'p',
        ids.map((id) => span(trace, id, id === 1 ? null : parentOf(id))),
      )
    }
  }
  send('a', (id) => id - 1)
  send('b', () => 1)
  pipeline.acceptSpans('p', [span('c', 1, null)])
  await pipeline.stop()

  expect(errors).toHaveLength(1)
  expect(written.requests).toHaveLength(2)
  expect(written.spans).toHaveLength(REQUESTS * SIZE + 1)
})

test('a downstream service that sends late is not counted as a new request, and is kept along with the first part', async () => {
  const { pipeline, written } = setup({ baselinePercent: 0 })
  pipeline.acceptSpans('p', [span('a', 1, null, { durationMs: 900 }), span('b', 1, null)])
  await settle()
  const late = { kind: 'server', layer: 'request', service: 'orders' } as const
  pipeline.acceptSpans('p', [span('a', 2, 1, late), span('b', 2, 1, late)])
  await pipeline.stop()

  const rows = written.requests.map((r) => [r.trace_id[0], r.service, r.is_root, r.sampled])
  expect(rows.toSorted((a, b) => (String(a) < String(b) ? -1 : 1))).toEqual([
    ['a', 'api', true, true],
    ['a', 'orders', false, true],
    ['b', 'api', true, false],
    ['b', 'orders', false, false],
  ])
  expect(written.spans).toHaveLength(2)
})

test('a step that arrives after its request is judged by itself, and does not look like a request that hangs', async () => {
  const { pipeline, written } = setup({ baselinePercent: 0 })
  pipeline.acceptSpans('p', [span('a', 1, null)])
  await settle()
  pipeline.acceptSpans('p', [span('a', 3, 2)])
  await pipeline.stop()
  expect(written.requests).toMatchObject([{ sampled: false }])
  expect(written.spans).toEqual([])
})

test('steps of a job that still runs wait for it, although the request that queued it was passed on before', async () => {
  const { pipeline, written } = setup()
  pipeline.acceptSpans('p', [span('a', 1, null), span('a', 2, 1, { kind: 'producer', layer: 'external' })])
  await settle()
  pipeline.acceptSpans('p', [span('a', 4, 3, { layer: 'db', durationMs: 7 })])
  await Bun.sleep(600)
  pipeline.acceptSpans('p', [span('a', 3, 2, { kind: 'consumer', layer: 'job', durationMs: 10 })])
  await pipeline.stop()
  expect(written.requests.map(({ layers }) => layers)).toEqual([
    { request: 0, external: 1 },
    { job: 3, db: 7 },
  ])
})

test('steps of a request that still runs wait for it, although another request of the same page was passed on before', async () => {
  const { pipeline, written } = setup()
  const request = { kind: 'server', layer: 'request', durationMs: 10 } as const
  // The browser started the trace and sends nothing here
  pipeline.acceptSpans('p', [span('a', 1, 98, request)])
  await settle()
  pipeline.acceptSpans('p', [span('a', 3, 2, { layer: 'db', durationMs: 7 })])
  await Bun.sleep(600)
  pipeline.acceptSpans('p', [span('a', 2, 99, request)])
  await pipeline.stop()
  expect(written.requests.map(({ layers }) => layers)).toEqual([{ request: 10 }, { request: 3, db: 7 }])
})

test('every request counts as a start when something outside of Vittas sends many of them in one trace', async () => {
  const { pipeline, written } = setup()
  const request = { kind: 'server', layer: 'request', hasRemoteParent: true } as const
  for (let i = 1; i <= 3; i++) {
    pipeline.acceptSpans('p', [span('a', i, 90 + i, request)])
    await settle()
  }
  await pipeline.stop()
  expect(written.requests.map((r) => r.is_root)).toEqual([true, true, true])
})

test('a job from a queue may arrive before the request that queued it, and both count as a start', async () => {
  const { pipeline, written } = setup()
  pipeline.acceptSpans('p', [span('a', 2, 1, { kind: 'consumer', layer: 'job', service: 'mailer' })])
  await settle()
  const queued = span('a', 1, 3, { kind: 'producer', layer: 'external' })
  pipeline.acceptSpans('p', [span('a', 3, 9, { kind: 'server', layer: 'request' }), queued])
  await pipeline.stop()
  expect(written.requests.map((r) => [r.service, r.is_root])).toEqual([
    ['mailer', true],
    ['api', true],
  ])
})

test('when the database stops until the backlog is full it stops accepting, and after it comes back everything accepted is there and it accepts again', async () => {
  const { pipeline, written, setOnline } = setup({}, 20_000)
  setOnline(false)
  let accepted = 0
  while (pipeline.accepting('p', 1))
    pipeline.acceptSpans('p', [span('abcdef0123456789'[accepted++ % 16]!, accepted, null)])
  expect(accepted).toBeGreaterThan(10)
  await settle()
  expect([pipeline.accepting('p', 1), written.requests.length]).toEqual([false, 0])
  setOnline(true)
  await settle()
  expect([pipeline.accepting('p', 1), written.requests.length]).toEqual([true, accepted])
  await pipeline.stop()
})

test('requests get their turn while a great many traces are assembled', async () => {
  const slowToAssemble = {
    get slowMs() {
      for (const start = performance.now(); performance.now() - start < 20;);
      return 500
    },
  }
  const { pipeline, written } = setup(slowToAssemble)
  const traces = Array.from({ length: 75 }, (_, i) => ({ ...span('a', 1, null), traceId: `${i}` }))
  pipeline.acceptSpans('p', traces)
  let longest = 0
  for (let before = performance.now(); written.requests.length < traces.length;) {
    await Bun.sleep(1)
    longest = Math.max(longest, performance.now() - before)
    before = performance.now()
  }
  await pipeline.stop()
  // All of them together take 1.5 seconds
  expect(longest).toBeLessThan(750)
})

test('one request that would become far too much is refused as a whole, whatever it has', async () => {
  const { pipeline, written } = setup()
  const source = { service: 'n'.repeat(256), serviceVersion: '', environment: 'default', attributes: {} }
  const line: Log = {
    ...source,
    timeMs: 0,
    level: 'info',
    logger: '',
    message: '',
    traceId: null,
    spanId: null,
  }
  const point: MetricPoint = {
    ...source,
    metric: 'n'.repeat(256),
    description: 'd'.repeat(1_024),
    unit: '',
    kind: 'gauge',
    cumulative: false,
    instance: '',
    scope: '',
    startMs: 0,
    timeMs: 0,
    value: 0,
    count: 0,
    sum: 0,
    buckets: new Map(),
    exemplars: [],
  }
  const text = 'x'.repeat(8_192)
  const large = Array.from({ length: 10_000 }, () => ({ message: text, attributes: { text } }))
  expect(() => pipeline.acceptMetrics('p', Array(50_000).fill(point))).toThrow('67108864 bytes')
  expect(() => pipeline.acceptLogs('p', Array(10_000).fill({ ...line, message: text }))).toThrow(
    '67108864 bytes',
  )
  const spans = large.map(({ attributes }, i) => span('a', i, null, { attributes }))
  expect(() => pipeline.acceptSpans('p', spans)).toThrow('67108864 bytes')
  await pipeline.stop()
  expect([written.metric_points, written.logs, written.spans]).toEqual([[], [], []])
})

test('logs are kept even when sampling drops their trace, and logs and metrics count toward the same backlog', async () => {
  const { pipeline, written, setOnline } = setup({ baselinePercent: 0 }, 20_000)
  const source = { service: 'api', serviceVersion: '', environment: 'default', attributes: {} }
  const log = (message: string): Log => ({
    ...source,
    timeMs: 0,
    level: 'info',
    logger: '',
    message,
    traceId: 'a'.repeat(32),
    spanId: idOf(1),
  })
  const point: MetricPoint = {
    ...source,
    metric: 'orders',
    description: '',
    unit: '',
    kind: 'histogram',
    cumulative: true,
    instance: '',
    scope: '',
    startMs: 0,
    timeMs: 0,
    value: 0,
    count: 3,
    sum: 30,
    buckets: new Map([
      [5, 1],
      [Number.POSITIVE_INFINITY, 2],
    ]),
    exemplars: [{ timeMs: 0, value: 12, traceId: 'a'.repeat(32), spanId: null }],
  }
  pipeline.acceptSpans('p', [span('a', 1, null)])
  pipeline.acceptLogs('p', [log('Paying')])
  pipeline.acceptMetrics('p', [point])
  await settle()
  expect(written.spans).toEqual([])
  expect(written.logs).toMatchObject([{ message: 'Paying', trace_id: 'a'.repeat(32) }])
  expect(written.metric_points).toMatchObject([
    {
      count: '3',
      buckets: { '5': '1', inf: '2' },
      'exemplars.value': [12],
      'exemplars.trace_id': ['a'.repeat(32)],
      'exemplars.span_id': [''],
    },
  ])

  setOnline(false)
  pipeline.acceptLogs('p', [log('x'.repeat(30_000))])
  expect(pipeline.accepting('p', 1)).toBe(false)
  setOnline(true)
  await pipeline.stop()
  expect(written.logs).toHaveLength(2)
})

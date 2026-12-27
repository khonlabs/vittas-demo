import { describe, expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { DEFAULT_SAMPLING_POLICY, type ReportDeployInput } from '@vitthas/contracts'
import type { Log, MetricPoint, Span } from '@vitthas/core'
import { createLogger } from '@vitthas/runtime'
import {
  API_KEY_HEADER,
  COMPOSER_PACKAGE,
  GO_MODULE,
  MAVEN_ARTIFACT,
  PYTHON_WHEEL,
  SDK_VERSION,
  sdkFile,
} from '@vitthas/semantics'
import { createApp } from './app'
import {
  ExportLogsServiceRequestSchema,
  ExportLogsServiceResponseSchema,
} from './otlp/gen/opentelemetry/proto/collector/logs/v1/logs_service_pb'
import { ExportMetricsServiceRequestSchema } from './otlp/gen/opentelemetry/proto/collector/metrics/v1/metrics_service_pb'
import {
  ExportTraceServiceRequestSchema,
  ExportTraceServiceResponseSchema,
} from './otlp/gen/opentelemetry/proto/collector/trace/v1/trace_service_pb'

const TRACE_ID = '5b8efff798038103d269b633813fc60c'
const SPAN_ID = 'eee19b7ec3c1b174'
const START = BigInt(Date.now()) * 1_000_000n
const attribute = (key: string, stringValue: string) => ({ key, value: { stringValue } })

const jsonBody = (span = {}) => ({
  resourceSpans: [
    {
      resource: { attributes: [attribute('service.name', 'shop'), attribute('service.version', '1.4.0')] },
      scopeSpans: [
        {
          spans: [
            {
              traceId: TRACE_ID,
              spanId: SPAN_ID,
              name: 'GET /orders',
              kind: 2,
              startTimeUnixNano: String(START),
              endTimeUnixNano: String(START + 25_500_000n),
              attributes: [
                attribute('fw.name', 'fastify'),
                { key: 'http.status_code', value: { intValue: '500' } },
              ],
              status: { code: 2 },
              events: [
                {
                  name: 'exception',
                  attributes: [
                    attribute('exception.type', 'TypeError'),
                    attribute('exception.message', 'boom'),
                  ],
                },
              ],
              ...span,
            },
          ],
        },
      ],
    },
  ],
})

const protobufBody = () =>
  toBinary(
    ExportTraceServiceRequestSchema,
    create(ExportTraceServiceRequestSchema, {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { value: { case: 'stringValue', value: 'shop' } } },
              { key: 'service.version', value: { value: { case: 'stringValue', value: '1.4.0' } } },
            ],
          },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: Buffer.from(TRACE_ID, 'hex'),
                  spanId: Buffer.from(SPAN_ID, 'hex'),
                  name: 'GET /orders',
                  kind: 2,
                  startTimeUnixNano: START,
                  endTimeUnixNano: START + 25_500_000n,
                  attributes: [
                    { key: 'fw.name', value: { value: { case: 'stringValue', value: 'fastify' } } },
                    { key: 'http.response.status_code', value: { value: { case: 'intValue', value: 500n } } },
                  ],
                  status: { code: 2 },
                  events: [
                    {
                      name: 'exception',
                      attributes: [
                        {
                          key: 'exception.type',
                          value: { value: { case: 'stringValue', value: 'TypeError' } },
                        },
                        {
                          key: 'exception.message',
                          value: { value: { case: 'stringValue', value: 'boom' } },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }),
  )

function setup({ full = false, databaseDown = false, sdkDirectory = '' } = {}) {
  const received: Span[] = []
  const logs: Log[] = []
  const points: MetricPoint[] = []
  const deploys: ReportDeployInput[] = []
  const keys = {
    resolve: async (key: string) => {
      if (databaseDown) throw new Error('Cannot connect to PostgreSQL')
      return key === 'vt_ok' ? { projectId: 'p1', policy: DEFAULT_SAMPLING_POLICY } : null
    },
  }
  const pipeline = {
    accepting: () => !full,
    acceptSpans: (_: string, spans: Span[]) => void received.push(...spans),
    acceptLogs: (_: string, items: Log[]) => void logs.push(...items),
    acceptMetrics: (_: string, items: MetricPoint[]) => void points.push(...items),
  }
  const app = createApp({
    keys,
    pipeline,
    reportDeploy: async (_, input) => void deploys.push(input),
    sdkDirectory,
    log: { ...createLogger('test'), error: () => {} },
  })
  const send = (
    body: string | Uint8Array<ArrayBuffer>,
    headers: Record<string, string> = {},
    path = '/v1/traces',
  ) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        body,
        headers: { [API_KEY_HEADER]: 'vt_ok', 'content-type': 'application/json', ...headers },
      }),
    )
  return { app, received, logs, points, deploys, send }
}

describe('POST /v1/traces', () => {
  test('protobuf, JSON with older attribute names, and gzip all give the same spans', async () => {
    const protobuf = { 'content-type': 'application/x-protobuf' }
    const receive = async (...message: Parameters<ReturnType<typeof setup>['send']>) => {
      const { received, send } = setup()
      expect((await send(...message)).status).toBe(200)
      return received[0]
    }
    const [first, second, third] = await Promise.all([
      receive(JSON.stringify(jsonBody())),
      receive(protobufBody(), protobuf),
      receive(Bun.gzipSync(protobufBody()), { ...protobuf, 'content-encoding': 'gzip' }),
    ])
    expect(first).toMatchObject({
      traceId: TRACE_ID,
      parentSpanId: null,
      service: 'shop',
      serviceVersion: '1.4.0',
      framework: 'fastify',
      layer: 'request',
      durationMs: 25.5,
      failed: true,
      exceptions: [{ type: 'TypeError', message: 'boom', stacktrace: '' }],
    })
    expect(second).toEqual(first!)
    expect(third).toEqual(first!)
  })

  test('an exception knows the process it happened in, as far as the app tells', async () => {
    const { received, send } = setup()
    const startedAt = new Date(Number(START / 1_000_000n) - 60_000).toISOString()
    const toldBy = (runtime: string, version: string) => {
      const told = jsonBody()
      told.resourceSpans[0]!.resource.attributes.push(
        attribute('host.name', 'shop-1'),
        attribute('process.runtime.name', runtime),
        attribute('process.runtime.version', version),
        attribute('process.creation.time', startedAt),
      )
      return told
    }
    await send(JSON.stringify(toldBy('nodejs', '22.15.0')))
    await send(JSON.stringify(toldBy('cpython', '3.14.0')))
    await send(JSON.stringify(jsonBody({ spanId: 'c'.repeat(16) })))
    const [known, python, unknown] = received.map((span) => span.exceptions[0]?.process)
    expect(known).toMatchObject({ host: 'shop-1', runtime: 'node 22.15.0' })
    expect(known?.uptimeMs).toBeCloseTo(60_025.5, 0)
    expect(python?.runtime).toBe('python 3.14.0')
    expect(unknown).toEqual({ host: '', runtime: '', uptimeMs: 0 })
  })

  test('a request and a metric of the same process name it the same', async () => {
    const { received, points, send } = setup()
    const resource = [attribute('service.name', 'shop'), attribute('host.name', 'shop-1')]
    const pid = { key: 'process.pid', value: { intValue: '42' } }
    const body = jsonBody()
    body.resourceSpans[0]!.resource.attributes.push(...resource, pid as never)
    await send(JSON.stringify(body))
    const gauge = { dataPoints: [{ timeUnixNano: String(START), asDouble: 1 }] }
    const scopeMetrics = [{ metrics: [{ name: 'queue.length', gauge }] }]
    const metrics = { resourceMetrics: [{ resource: { attributes: [...resource, pid] }, scopeMetrics }] }
    await send(JSON.stringify(metrics), {}, '/v1/metrics')
    expect(received[0]!.instance).toBe('shop-1:42')
    expect(points[0]!.instance).toBe('shop-1:42')
  })

  test('invalid spans are skipped, and the answer says how many', async () => {
    const { received, send } = setup()
    const response = await send(JSON.stringify(jsonBody({ startTimeUnixNano: '1000', traceId: 'xyz' })))
    expect(await response.json()).toMatchObject({ partialSuccess: { rejectedSpans: '1' } })
    expect(received).toEqual([])
  })

  test('answers in protobuf when the request is protobuf', async () => {
    const response = await setup().send(protobufBody(), { 'content-type': 'application/x-protobuf' })
    expect(response.headers.get('content-type')).toBe('application/x-protobuf')
    const body = fromBinary(ExportTraceServiceResponseSchema, new Uint8Array(await response.arrayBuffer()))
    expect(body.partialSuccess).toBeUndefined()
  })

  test.each([
    ['a missing key', '{}', { [API_KEY_HEADER]: '' }, 401],
    ['a wrong key', '{}', { [API_KEY_HEADER]: 'vt_no' }, 401],
    ['broken JSON', '{', {}, 400],
    ['broken protobuf', 'not protobuf', { 'content-type': 'application/x-protobuf' }, 400],
    ['broken gzip', 'not gzip', { 'content-encoding': 'gzip' }, 400],
  ])('%s', async (_, body, headers, status) => {
    const response = await setup().send(body, headers as Record<string, string>)
    expect(response.status).toBe(status)
    expect(response.headers.get('content-type')).toContain('application/problem+json')
  })

  test('sending the same batch again after a lost answer gives the same answer without counting twice', async () => {
    const { received, send } = setup()
    const body = jsonBody()
    const { spans } = body.resourceSpans[0]!.scopeSpans[0]!
    spans.push({ ...spans[0]!, traceId: 'xyz' })
    const first = await send(JSON.stringify(body))
    const second = await send(JSON.stringify(body))
    expect(await second.json()).toEqual(await first.json())
    expect(received).toHaveLength(1)
  })

  test.each([
    ['a full backlog', { full: true }],
    ['an API key that cannot be checked because the database is down', { databaseDown: true }],
  ])('%s makes the SDK send again instead of losing the data', async (_, state) => {
    const { received, send } = setup(state)
    const response = await send(JSON.stringify(jsonBody()))
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('5')
    expect(received).toEqual([])
  })
})

const PROTOBUF = { 'content-type': 'application/x-protobuf' }
const text = (value: string) => ({ value: { case: 'stringValue' as const, value } })

describe('POST /v1/logs', () => {
  const logsBody = (...logRecords: object[]) =>
    JSON.stringify({
      resourceLogs: [
        {
          resource: {
            attributes: [attribute('service.name', 'shop'), attribute('service.version', '1.4.0')],
          },
          scopeLogs: [{ scope: { name: 'OrdersService' }, logRecords }],
        },
      ],
    })
  const record = {
    timeUnixNano: String(START),
    severityNumber: 17,
    body: { stringValue: 'Payment failed' },
    attributes: [{ key: 'orderId', value: { intValue: '42' } }],
    traceId: TRACE_ID,
    spanId: SPAN_ID,
  }

  test('protobuf and JSON give the same log, tied to the span that wrote it', async () => {
    const [json, protobuf] = [setup(), setup()]
    await json.send(logsBody(record), {}, '/v1/logs')
    const body = toBinary(
      ExportLogsServiceRequestSchema,
      create(ExportLogsServiceRequestSchema, {
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: 'service.name', value: text('shop') },
                { key: 'service.version', value: text('1.4.0') },
              ],
            },
            scopeLogs: [
              {
                scope: { name: 'OrdersService' },
                logRecords: [
                  {
                    timeUnixNano: START,
                    severityNumber: 17,
                    body: text('Payment failed'),
                    attributes: [{ key: 'orderId', value: { value: { case: 'intValue', value: 42n } } }],
                    traceId: Buffer.from(TRACE_ID, 'hex'),
                    spanId: Buffer.from(SPAN_ID, 'hex'),
                  },
                ],
              },
            ],
          },
        ],
      }),
    )
    const response = await protobuf.send(body, PROTOBUF, '/v1/logs')
    const answer = fromBinary(ExportLogsServiceResponseSchema, new Uint8Array(await response.arrayBuffer()))
    expect(answer.partialSuccess).toBeUndefined()
    expect(json.logs).toEqual([
      {
        service: 'shop',
        serviceVersion: '1.4.0',
        environment: 'default',
        timeMs: Number(START / 1_000_000n),
        level: 'error',
        logger: 'OrdersService',
        message: 'Payment failed',
        traceId: TRACE_ID,
        spanId: SPAN_ID,
        attributes: { orderId: '42' },
      },
    ])
    expect(protobuf.logs).toEqual(json.logs)
  })

  test('a logger that says little still gives a readable log', async () => {
    const { logs, send } = setup()
    const observed = { observedTimeUnixNano: String(START) }
    await send(
      logsBody(
        { ...observed, severityText: 'WARNING', body: { stringValue: 'Disk is almost full' } },
        { ...observed, eventName: 'user.signed_in' },
        {
          ...observed,
          body: { kvlistValue: { values: [attribute('step', 'refund')] } },
        },
      ),
      {},
      '/v1/logs',
    )
    expect(logs.map(({ level, message, traceId }) => [level, message, traceId])).toEqual([
      ['warn', 'Disk is almost full', null],
      ['info', 'user.signed_in', null],
      ['info', '{"step":"refund"}', null],
    ])
  })

  test('a log with an invalid time is skipped, and the answer says how many', async () => {
    const { logs, send } = setup()
    const response = await send(logsBody(record, { ...record, timeUnixNano: '1000' }), {}, '/v1/logs')
    expect(await response.json()).toMatchObject({ partialSuccess: { rejectedLogRecords: '1' } })
    expect(logs).toHaveLength(1)
  })

  test('a batch that is sent twice is stored once', async () => {
    const { logs, send } = setup()
    for (let sent = 0; sent < 2; sent++) await send(logsBody(record), {}, '/v1/logs')
    expect(logs).toHaveLength(1)
  })
})

describe('POST /v1/metrics', () => {
  const INSTANCE = [attribute('service.name', 'shop'), attribute('service.instance.id', 'shop-1')]
  const metricsBody = (...metrics: object[]) =>
    JSON.stringify({ resourceMetrics: [{ resource: { attributes: INSTANCE }, scopeMetrics: [{ metrics }] }] })
  const receive = async (...metrics: object[]) => {
    const { points, send } = setup()
    const response = await send(metricsBody(...metrics), {}, '/v1/metrics')
    return { points, answer: await response.json() }
  }
  const point = { startTimeUnixNano: String(START - 60_000_000_000n), timeUnixNano: String(START) }

  const exemplar = {
    timeUnixNano: String(START - 1_000_000n),
    asInt: '2',
    traceId: TRACE_ID,
    spanId: SPAN_ID,
  }

  test('protobuf and JSON give the same data point', async () => {
    const { points } = await receive({
      name: 'orders.created',
      unit: '{order}',
      description: 'Orders that were paid',
      sum: {
        aggregationTemporality: 2,
        isMonotonic: true,
        dataPoints: [
          {
            ...point,
            asInt: '7',
            attributes: [attribute('plan', 'pro'), attribute('area', 'th')],
            exemplars: [exemplar],
          },
        ],
      },
    })
    expect(points).toEqual([
      {
        service: 'shop',
        serviceVersion: '',
        environment: 'default',
        metric: 'orders.created',
        description: 'Orders that were paid',
        unit: '{order}',
        kind: 'counter',
        cumulative: true,
        instance: 'shop-1',
        attributes: { area: 'th', plan: 'pro' },
        startMs: Number(START / 1_000_000n) - 60_000,
        timeMs: Number(START / 1_000_000n),
        value: 7,
        count: 0,
        sum: 0,
        buckets: new Map(),
        exemplars: [{ timeMs: Number(START / 1_000_000n) - 1, value: 2, traceId: TRACE_ID, spanId: SPAN_ID }],
      },
    ])

    const { points: fromProtobuf, send } = setup()
    const body = create(ExportMetricsServiceRequestSchema, {
      resourceMetrics: [
        {
          resource: {
            attributes: INSTANCE.map(({ key, value }) => ({ key, value: text(value.stringValue) })),
          },
          scopeMetrics: [
            {
              metrics: [
                {
                  name: 'orders.created',
                  unit: '{order}',
                  description: 'Orders that were paid',
                  data: {
                    case: 'sum',
                    value: {
                      aggregationTemporality: 2,
                      isMonotonic: true,
                      dataPoints: [
                        {
                          startTimeUnixNano: START - 60_000_000_000n,
                          timeUnixNano: START,
                          value: { case: 'asInt', value: 7n },
                          attributes: [
                            { key: 'plan', value: text('pro') },
                            { key: 'area', value: text('th') },
                          ],
                          exemplars: [
                            {
                              timeUnixNano: START - 1_000_000n,
                              value: { case: 'asInt', value: 2n },
                              traceId: Buffer.from(TRACE_ID, 'hex'),
                              spanId: Buffer.from(SPAN_ID, 'hex'),
                            },
                          ],
                        },
                      ],
                    },
                  },
                },
              ],
            },
          ],
        },
      ],
    })
    await send(toBinary(ExportMetricsServiceRequestSchema, body), PROTOBUF, '/v1/metrics')
    expect(fromProtobuf).toEqual(points)
  })

  test('a measurement without a request to open is left out, and the point is still kept', async () => {
    const { points } = await receive({
      name: 'email.duration',
      histogram: {
        aggregationTemporality: 1,
        dataPoints: [
          {
            ...point,
            count: '4',
            sum: 60,
            bucketCounts: ['4'],
            exemplars: [
              { ...exemplar, spanId: undefined },
              { ...exemplar, traceId: undefined },
              { ...exemplar, traceId: '0'.repeat(32) },
              { ...exemplar, timeUnixNano: undefined },
            ],
          },
        ],
      },
    })
    expect(points).toHaveLength(1)
    expect(points[0]!.exemplars).toMatchObject([{ traceId: TRACE_ID, spanId: null }])
  })

  test('a gauge belongs to no request, although an SDK names the one that changed it last', async () => {
    const { points } = await receive({
      name: 'connections.open',
      sum: {
        aggregationTemporality: 2,
        isMonotonic: false,
        dataPoints: [{ ...point, asInt: '4', exemplars: [exemplar] }],
      },
    })
    expect(points).toMatchObject([{ kind: 'gauge', value: 4, exemplars: [] }])
  })

  test('a sum that can go down is a gauge, because its value matters and not its change', async () => {
    const { points } = await receive({
      name: 'db.client.connection.count',
      sum: { aggregationTemporality: 2, dataPoints: [{ ...point, asInt: '12' }] },
    })
    expect(points[0]).toMatchObject({ kind: 'gauge', value: 12 })
  })

  test('histograms keep how many measurements fell in each bucket, by its upper bound', async () => {
    const { points } = await receive(
      {
        name: 'explicit',
        histogram: {
          aggregationTemporality: 1,
          dataPoints: [
            { ...point, count: '6', sum: 95, bucketCounts: ['1', '3', '2'], explicitBounds: [10, 20] },
          ],
        },
      },
      {
        name: 'exponential',
        exponentialHistogram: {
          aggregationTemporality: 2,
          dataPoints: [
            {
              ...point,
              count: '4',
              sum: 9,
              scale: 0,
              zeroCount: '1',
              positive: { offset: 1, bucketCounts: ['2', '1'] },
            },
          ],
        },
      },
    )
    expect(points).toMatchObject([
      { kind: 'histogram', cumulative: false, count: 6, sum: 95 },
      { kind: 'histogram', cumulative: true, count: 4, sum: 9 },
    ])
    expect(points.map(({ buckets }) => [...buckets])).toEqual([
      [
        [10, 1],
        [20, 3],
        [Infinity, 2],
      ],
      // The first bucket starts at 2, so what is in it is between 2 and 4
      [
        [0, 1],
        [2, 0],
        [4, 2],
        [8, 1],
      ],
    ])
  })

  test('exponential histograms of a different resolution end up in the same buckets', async () => {
    const histogram = (scale: number, offset: number, bucketCounts: string[]) => ({
      name: 'h',
      exponentialHistogram: {
        aggregationTemporality: 1,
        dataPoints: [{ ...point, count: '4', sum: 9, scale, positive: { offset, bucketCounts } }],
      },
    })
    // Four buckets between 1 and 2^(4/16) at scale 4 are two buckets at scale 3
    const { points } = await receive(histogram(4, 0, ['1', '1', '1', '1']), histogram(3, 0, ['2', '2']))
    expect([...points[0]!.buckets]).toEqual([...points[1]!.buckets])
  })

  test('a point without a name or a sensible time is skipped, and the end of a series is not a measurement', async () => {
    const { points, answer } = await receive(
      { name: '', gauge: { dataPoints: [{ ...point, asDouble: 1 }] } },
      { name: 'old', gauge: { dataPoints: [{ ...point, timeUnixNano: '1000', asDouble: 1 }] } },
      { name: 'ended', gauge: { dataPoints: [{ ...point, flags: 1 }] } },
      { name: 'fine', gauge: { dataPoints: [{ ...point, asDouble: 0.5 }] } },
    )
    expect(points.map(({ metric, value }) => [metric, value])).toEqual([['fine', 0.5]])
    expect(answer).toMatchObject({ partialSuccess: { rejectedDataPoints: '2' } })
  })
})

describe('POST /v1/deploys', () => {
  test('accepts deploys from CI and requires only the service name and version', async () => {
    const { deploys, send } = setup()
    const response = await send(JSON.stringify({ service: 'shop', version: '1.5.0' }), {}, '/v1/deploys')
    expect(response.status).toBe(204)
    expect(deploys).toEqual([{ service: 'shop', version: '1.5.0', environment: 'default', filesChanged: [] }])
  })

  test('incomplete data names the wrong field, and an API key is required', async () => {
    const { send } = setup()
    const invalid = await send(JSON.stringify({ service: 'shop' }), {}, '/v1/deploys')
    expect(invalid.status).toBe(422)
    expect(await invalid.json()).toMatchObject({ property: '/version' })
    const body = JSON.stringify({ service: 'shop', version: '1' })
    expect((await send(body, { [API_KEY_HEADER]: 'vt_no' }, '/v1/deploys')).status).toBe(401)
  })
})

test('serves the SDK for every language and in every published version, without an API key', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'vitthas-sdk-'))
  const files = [
    sdkFile('elysia'),
    'vitthas-elysia-0.0.1.tgz',
    `go/${GO_MODULE}/vitthasgin/@v/list`,
    `maven/io/github/khonlabs/${MAVEN_ARTIFACT}/maven-metadata.xml`,
    `python/${PYTHON_WHEEL}`,
    'composer/packages.json',
    `composer/${COMPOSER_PACKAGE}/${SDK_VERSION}.zip`,
  ]
  await Promise.all(files.map((file) => Bun.write(join(folder, 'sdk', file), `content of ${file}`)))
  const { app } = setup({ sdkDirectory: join(folder, 'sdk') })
  for (const file of files) {
    const address = `http://localhost/sdk/${file}`
    expect(await (await app.fetch(new Request(address))).text()).toBe(`content of ${file}`)
    expect((await app.fetch(new Request(address, { method: 'HEAD' }))).status).toBe(200)
  }
})

test('serves nothing that is not a file of the SDK', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'vitthas-sdk-'))
  await Bun.write(join(folder, 'secret'), 'secret')
  await Bun.write(join(folder, 'sdk/.env'), 'secret')
  await Bun.write(join(folder, 'sdk/go/list'), 'v0.0.1')
  const { app } = setup({ sdkDirectory: join(folder, 'sdk') })
  const paths = [
    'vitthas-elysia-0.0.2.tgz',
    '',
    'go',
    'go/',
    '.env',
    '..%2Fsecret',
    'go/..%2F..%2Fsecret',
    'go%2F%2E%2E%2F%2E%2E%2Fsecret',
    '..%5Csecret',
    '%252E%252E%2Fsecret',
  ]
  for (const path of paths) {
    const answer = await app.fetch(new Request(`http://localhost/sdk/${path}`))
    expect({ path, status: answer.status }).toEqual({ path, status: 404 })
  }
})

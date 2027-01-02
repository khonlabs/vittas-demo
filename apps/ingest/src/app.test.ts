import { describe, expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync, gzipSync, zstdCompressSync } from 'node:zlib'
import { create, fromBinary, fromJson, toBinary } from '@bufbuild/protobuf'
import { DEFAULT_SAMPLING_POLICY, type ReportDeployInput } from '@vittas/contracts'
import { answerTimesOf, type Log, type MetricPoint, type Span } from '@vittas/core'
import { createLogger } from '@vittas/runtime'
import {
  API_KEY_HEADER,
  COMPOSER_PACKAGE,
  GO_MODULE,
  MAVEN_ARTIFACT,
  PYTHON_WHEEL,
  SDK_VERSION,
  sdkFile,
} from '@vittas/semantics'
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
const GZIP = { 'content-encoding': 'gzip' }
const PROTOBUF = { 'content-type': 'application/x-protobuf' }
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

/** One span with a great many empty attributes, which take two bytes each in protobuf */
function emptyAttributes(count: number) {
  const field = (tag: number, body: Uint8Array) => {
    const length = []
    for (let rest = body.length; rest > 0; rest = Math.floor(rest / 128))
      length.push((rest % 128) + (rest >= 128 ? 128 : 0))
    return Buffer.concat([Buffer.from([tag, ...length]), body])
  }
  const attributes = Buffer.alloc(count * 2, Buffer.from([0x4a, 0]))
  // Field 2 of the span's scope, in field 2 of its resource, in field 1 of the request
  return gzipSync(field(0x0a, field(0x12, field(0x12, attributes))))
}

/** `room` is how many spans fit in the backlog */
function setup({ room = Number.POSITIVE_INFINITY, databaseDown = false, sdkDirectory = '' } = {}) {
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
    accepting: () => received.length < room,
    hold: () => {},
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
  test('a span says that its parent ran in another process only when the app is sure of it', async () => {
    const { received, send } = setup()
    const parentSpanId = 'c'.repeat(16)
    const flags = [undefined, null, 1, 0x100, 0x200, 0x300, 0x301]
    for (const flag of flags) await send(JSON.stringify(jsonBody({ parentSpanId, flags: flag })))
    const request = create(ExportTraceServiceRequestSchema, {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: Buffer.from(TRACE_ID, 'hex'),
                  spanId: Buffer.from(SPAN_ID, 'hex'),
                  startTimeUnixNano: START,
                  endTimeUnixNano: START,
                  flags: 0x300,
                },
              ],
            },
          ],
        },
      ],
    })
    await send(toBinary(ExportTraceServiceRequestSchema, request), PROTOBUF)
    expect(received.map((span) => span?.hasRemoteParent)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
      true,
      true,
    ])
  })

  test('protobuf, JSON with older attribute names or names of enums, and every compression all give the same spans', async () => {
    const receive = async (...message: Parameters<ReturnType<typeof setup>['send']>) => {
      const { received, send } = setup()
      expect((await send(...message)).status).toBe(200)
      return received[0]
    }
    const first = await receive(JSON.stringify(jsonBody()))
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
    const named = jsonBody({ kind: 'SPAN_KIND_SERVER', status: { code: 'STATUS_CODE_ERROR' } })
    expect(await receive(JSON.stringify(named))).toEqual(first!)
    expect(await receive(protobufBody(), PROTOBUF)).toEqual(first!)
    const compressed = [
      ['gzip', gzipSync],
      ['deflate', deflateSync],
      ['ZSTD', zstdCompressSync],
    ] as const
    for (const [encoding, compress] of compressed) {
      const headers = { ...PROTOBUF, 'content-encoding': encoding }
      expect(await receive(new Uint8Array(compress(protobufBody())), headers)).toEqual(first!)
    }
  })

  test('text that a database refuses is cleaned in every place, and cutting leaves no half of an emoji', async () => {
    const { received, logs, deploys, send } = setup()
    const broken = 'a\0b\ud83d'
    const clean = 'a\ufffdb\ufffd'
    const exception = [
      attribute('exception.type', broken),
      attribute('exception.message', `${'x'.repeat(8_191)}\u{1f600}`),
      attribute('exception.stacktrace', broken),
    ]
    const body = jsonBody({
      name: broken,
      status: { code: 2, message: broken },
      attributes: [attribute(broken, broken), attribute('fw.name', broken), attribute('fw.native', broken)],
      events: [{ name: 'exception', attributes: exception }],
    })
    body.resourceSpans[0]!.resource.attributes = [
      'service.name',
      'service.version',
      'deployment.environment.name',
      'service.instance.id',
      'host.name',
      'process.runtime.name',
    ].map((name) => attribute(name, broken))
    await send(JSON.stringify(body))
    const process = { host: clean, runtime: clean, uptimeMs: 0 }
    expect(received).toMatchObject([
      {
        name: clean,
        service: clean,
        serviceVersion: clean,
        environment: clean,
        instance: clean,
        framework: clean,
        native: clean,
        statusMessage: clean,
        attributes: { [clean]: clean },
        exceptions: [{ type: clean, message: `${'x'.repeat(8_191)}\ufffd`, stacktrace: clean, process }],
      },
    ])

    const record = {
      timeUnixNano: String(START),
      body: { stringValue: broken },
      attributes: [attribute('a', broken)],
    }
    const scopeLogs = [{ scope: { name: broken }, logRecords: [record] }]
    await send(JSON.stringify({ resourceLogs: [{ scopeLogs }] }), {}, '/v1/logs')
    expect(logs).toMatchObject([{ message: clean, logger: clean, attributes: { a: clean } }])

    const deploy = {
      service: broken,
      version: broken,
      environment: broken,
      commit: broken,
      message: broken,
      author: broken,
      filesChanged: [broken],
    }
    await send(JSON.stringify(deploy), {}, '/v1/deploys')
    expect(deploys as unknown[]).toEqual([
      { ...Object.fromEntries(Object.keys(deploy).map((field) => [field, clean])), filesChanged: [clean] },
    ])
  })

  test('bodies, cookies and headers with secrets are never stored, whoever sent them', async () => {
    const { received, send } = setup()
    const secret = [
      'http.request.body',
      'http.response.body',
      'http.request.cookie',
      'http.request.header.authorization',
      'http.request.header.Proxy-Authorization',
      'http.request.header.cookie',
      'http.response.header.set-cookie',
      'http.request.header.x-api-key',
      'http.request.header.x_auth_token',
      'rpc.grpc.request.metadata.authorization',
    ]
    // The first three say nothing secret, and the app chose the last two by itself
    const kept = [
      'http.request.body.size',
      'http.request.header.user-agent',
      'http.response.header.content-type',
      'order.token_count',
      'checkout.cookie',
    ]
    const attributes = [...secret, ...kept].map((name) => attribute(name, 'x'))
    await send(JSON.stringify(jsonBody({ attributes })))
    expect(Object.keys(received[0]!.attributes)).toEqual(kept)
  })

  test('a stream from plain OpenTelemetry is known by its content type, under both names of the attribute and as a list', async () => {
    const type = { arrayValue: { values: [{ stringValue: 'text/event-stream; charset=utf-8' }] } }
    for (const key of ['http.response.header.content-type', 'http.response.header.content_type']) {
      const { received, send } = setup()
      await send(JSON.stringify(jsonBody({ attributes: [{ key, value: type }] })))
      expect(answerTimesOf(received[0]!)).toEqual({ durationMs: 0, streamMs: 25.5 })
    }
  })

  test('a list or an object becomes readable JSON, however deep it is', async () => {
    const list = (...values: object[]) => ({ arrayValue: { values } })
    const nested = Array.from({ length: 30 }).reduce<object>((inner) => list(inner), { stringValue: '"' })
    const attributes = [
      { key: 'ids', value: list({ intValue: '7' }, { stringValue: 'x' }, { boolValue: true }, {}) },
      { key: 'order', value: { kvlistValue: { values: [{ key: 'lines', value: list(list()) }] } } },
      { key: 'exact', value: list({ intValue: '9007199254740993' }, { doubleValue: 0.5 }) },
      { key: 'nested', value: nested },
      { key: 'constructor', value: { stringValue: 'Order' } },
      { key: 'empty' },
    ]
    const { received, send } = setup()
    await send(JSON.stringify(jsonBody({ attributes })))
    // OTLP has ids in hex, and the usual JSON of protobuf in base64
    const [traceId, spanId] = [TRACE_ID, SPAN_ID].map((id) => Buffer.from(id, 'hex').toString('base64'))
    const request = fromJson(ExportTraceServiceRequestSchema, jsonBody({ attributes, traceId, spanId }))
    await send(toBinary(ExportTraceServiceRequestSchema, request), PROTOBUF)
    const expected = {
      ids: '[7,"x",true,null]',
      order: '{"lines":[[]]}',
      exact: '["9007199254740993",0.5]',
      nested: `${'['.repeat(30)}"\\""${']'.repeat(30)}`,
      constructor: 'Order',
      empty: '',
    }
    expect(received.map(({ attributes }) => attributes)).toEqual([expected, expected])
  })

  describe('a method that the caller of an app made up', () => {
    const receive = async (name: string, attributes: Record<string, string>) => {
      const { received, send } = setup()
      const list = Object.entries(attributes).map(([key, value]) => attribute(key, value))
      await send(JSON.stringify(jsonBody({ name, attributes: list })))
      return received[0]!
    }

    test.each(['http.request.method', 'http.method'])(
      'never gets into the data, neither from %s nor from the name of the span',
      async (key) => {
        const span = await receive('HUNTER2 /orders/:id', {
          [key]: 'HUNTER2',
          'http.request.method_original': 'HUNTER2',
          'http.route': '/orders/:id',
        })
        expect(span.name).toBe('_OTHER /orders/:id')
        expect(span.attributes).toEqual({ 'http.request.method': '_OTHER', 'http.route': '/orders/:id' })
      },
    )

    test('is not in the name of the handler either, and handlers with other names keep them', async () => {
      const nameOf = async (name: string, native: string) =>
        (await receive(name, { 'fw.layer': 'handler', 'fw.native': native })).name
      expect(await nameOf('hunter2 /orders', 'route handler')).toBe('_OTHER /orders')
      expect(await nameOf('GET /orders', 'route handler')).toBe('GET /orders')
      expect(await nameOf('showOrders', 'route handler')).toBe('showOrders')
      expect(await nameOf('page /orders', 'page')).toBe('page /orders')
    })

    test.each(['GET', 'QUERY', '_OTHER'])('is not what %s is', async (method) => {
      const span = await receive(`${method} /orders`, { 'http.request.method': method })
      expect([span.name, span.attributes['http.request.method']]).toEqual([`${method} /orders`, method])
    })
  })

  test('an exception is found behind any number of other events', async () => {
    const { received, send } = setup()
    const { events } = jsonBody().resourceSpans[0]!.scopeSpans[0]!.spans[0]!
    await send(JSON.stringify(jsonBody({ events: [...Array(200).fill({ name: 'message' }), ...events] })))
    expect(received[0]?.exceptions).toMatchObject([{ type: 'TypeError' }])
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

  test('spans with an invalid id or time are skipped, and the answer says how many', async () => {
    const { received, send } = setup()
    const DAY = 86_400_000_000_000n
    const body = jsonBody()
    const { spans } = body.resourceSpans[0]!.scopeSpans[0]!
    spans.push(
      { ...spans[0]!, traceId: 'xyz' },
      { ...spans[0]!, startTimeUnixNano: '1000' },
      // A clock that jumped while the span was open would make a partition of its own
      { ...spans[0]!, endTimeUnixNano: String(START + 30n * DAY) },
    )
    const response = await send(JSON.stringify(body))
    expect(await response.json()).toMatchObject({ partialSuccess: { rejectedSpans: '3' } })
    expect(received).toHaveLength(1)
  })

  test('a list that is null is an empty one', async () => {
    const { received, send } = setup()
    const span = jsonBody({ attributes: null, events: null, status: null, parentSpanId: null })
    const nothing = [{ scopeSpans: null }, { scopeSpans: [{ spans: null }] }]
    const body = { resourceSpans: [...span.resourceSpans, ...nothing] }
    expect((await send(JSON.stringify(body))).status).toBe(200)
    expect((await send('{"resourceSpans":null}')).status).toBe(200)
    expect(received).toMatchObject([{ attributes: {}, exceptions: [], failed: false }])
  })

  test('names that every row repeats are cut to a length that only a mistake has', async () => {
    const { received, send } = setup()
    const body = jsonBody()
    const long = 'x'.repeat(100_000)
    body.resourceSpans[0]!.resource.attributes = [
      attribute('service.name', long),
      attribute('service.version', long),
      attribute('host.name', long),
    ]
    await send(JSON.stringify(body))
    const name = 'x'.repeat(256)
    expect(received).toMatchObject([{ service: name, serviceVersion: name, instance: name }])
  })

  test('answers in protobuf when the request is protobuf', async () => {
    const response = await setup().send(protobufBody(), PROTOBUF)
    expect(response.headers.get('content-type')).toBe('application/x-protobuf')
    const body = fromBinary(ExportTraceServiceResponseSchema, new Uint8Array(await response.arrayBuffer()))
    expect(body.partialSuccess).toBeUndefined()
  })

  test.each([
    ['a missing key', '{}', { [API_KEY_HEADER]: '' }, 401],
    ['a wrong key', '{}', { [API_KEY_HEADER]: 'vt_no' }, 401],
    ['broken JSON', '{', {}, 400],
    ['broken protobuf', 'not protobuf', PROTOBUF, 400],
    ['broken gzip', 'not gzip', GZIP, 400],
    ['a compression that is not supported', '{}', { 'content-encoding': 'br' }, 415],
    ['data that is too large once decompressed', gzipSync(Buffer.alloc(20_000_000)), GZIP, 413],
    [
      'more spans than one request can have',
      JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: Array(50_001).fill({}) }] }] }),
      {},
      413,
    ],
    [
      'more apps than one request can have',
      JSON.stringify({ resourceSpans: Array(50_001).fill({}) }),
      {},
      413,
    ],
    ['more parts than any real data has', emptyAttributes(7_000_000), { ...PROTOBUF, ...GZIP }, 413],
  ])('%s', async (_, body, headers, status) => {
    const response = await setup().send(body as string, headers as Record<string, string>)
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
    ['a full backlog', { room: 0 }],
    ['an API key that cannot be checked because the database is down', { databaseDown: true }],
  ])('%s makes the SDK send again instead of losing the data', async (_, state) => {
    const { received, send } = setup(state)
    const response = await send(JSON.stringify(jsonBody()))
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('1')
    expect(received).toEqual([])
  })

  test('batches that arrive at the same moment do not all go into the last free place', async () => {
    const { received, send } = setup({ room: 1 })
    const statusOf = async (name: string) => (await send(JSON.stringify(jsonBody({ name })))).status
    const statuses = await Promise.all(['a', 'b', 'c'].map(statusOf))
    expect(statuses.filter((status) => status === 503)).toHaveLength(2)
    expect(received).toHaveLength(1)
  })
})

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
        { ...observed, severityNumber: 'SEVERITY_NUMBER_ERROR2', body: { stringValue: 'Disk is slow' } },
        { ...observed, severityText: 'CRITICAL', body: { stringValue: 'Disk is full' } },
        { ...observed, severityText: 'NOTICE', body: { stringValue: 'Disk was changed' } },
        { ...observed, severityText: 'err', body: { stringValue: 'Disk is gone' } },
        { ...observed, severityText: 'Verbose', body: { stringValue: 'Disk is fine' } },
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
      ['error', 'Disk is slow', null],
      ['fatal', 'Disk is full', null],
      ['info', 'Disk was changed', null],
      ['error', 'Disk is gone', null],
      ['debug', 'Disk is fine', null],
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
  const SCOPE = { name: 'checkout', version: '2.1.0' }
  const metricsBody = (...metrics: object[]) =>
    JSON.stringify({
      resourceMetrics: [{ resource: { attributes: INSTANCE }, scopeMetrics: [{ scope: SCOPE, metrics }] }],
    })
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
        scope: 'checkout@2.1.0',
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
              scope: SCOPE,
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

  test('a request with more buckets than any real data has is refused, before they become rows', async () => {
    const { points, send } = setup()
    const dataPoint = { ...point, scale: 3, positive: { offset: -1000, bucketCounts: Array(2000).fill(1) } }
    const exponentialHistogram = { aggregationTemporality: 1, dataPoints: Array(1200).fill(dataPoint) }
    const response = await send(metricsBody({ name: 'size', exponentialHistogram }), {}, '/v1/metrics')
    expect(response.status).toBe(413)
    expect(points).toEqual([])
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

  test('an amount belongs to no request, although an SDK names the one that changed it last', async () => {
    const { points } = await receive({
      name: 'connections.open',
      sum: {
        aggregationTemporality: 2,
        isMonotonic: false,
        dataPoints: [{ ...point, asInt: '4', exemplars: [exemplar] }],
      },
    })
    expect(points).toMatchObject([{ kind: 'amount', value: 4, exemplars: [] }])
  })

  test('a sum that can go down is an amount, because its value matters and not its change', async () => {
    const { points } = await receive({
      name: 'db.client.connection.count',
      sum: { aggregationTemporality: 2, dataPoints: [{ ...point, asInt: '12' }] },
    })
    expect(points[0]).toMatchObject({ kind: 'amount', value: 12 })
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

  test('the change of a sum that can go down is not taken for its amount, and the answer says why', async () => {
    const connections = (name: string, aggregationTemporality: number, asInt: string) => ({
      name,
      sum: { isMonotonic: false, aggregationTemporality, dataPoints: [{ ...point, asInt }] },
    })
    const { points, answer } = await receive(
      connections('delta.connections', 1, '-2'),
      connections('open.connections', 2, '5'),
    )
    expect(points.map(({ metric, kind, value }) => [metric, kind, value])).toEqual([
      ['open.connections', 'amount', 5],
    ])
    expect(answer).toMatchObject({
      partialSuccess: {
        rejectedDataPoints: '1',
        errorMessage: expect.stringContaining('cumulative temporality'),
      },
    })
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
    expect(deploys).toEqual([{ service: 'shop', version: '1.5.0', filesChanged: [] }])
  })

  test('incomplete data names the wrong field, and an API key is required', async () => {
    const { send } = setup()
    const invalid = await send(JSON.stringify({ service: 'shop' }), {}, '/v1/deploys')
    expect(invalid.status).toBe(422)
    expect(await invalid.json()).toMatchObject({ property: '/version' })
    const body = JSON.stringify({ service: 'shop', version: '1' })
    expect((await send(body, { [API_KEY_HEADER]: 'vt_no' }, '/v1/deploys')).status).toBe(401)
    expect((await send('{', {}, '/v1/deploys')).status).toBe(400)
  })

  test('a deploy is not even read without a good key or without room for it, so nobody can fill the memory', async () => {
    const { app } = setup({ room: 0 })
    const statusFor = async (key: string) => {
      const request = new Request('http://localhost/v1/deploys', {
        method: 'POST',
        body: JSON.stringify({ service: 'shop', version: '1' }),
        headers: { [API_KEY_HEADER]: key, 'content-type': 'application/json' },
      })
      const { status } = await app.fetch(request)
      return { status, read: request.bodyUsed }
    }
    expect(await statusFor('vt_no')).toEqual({ status: 401, read: false })
    expect(await statusFor('vt_ok')).toEqual({ status: 503, read: false })
  })
})

test('serves the SDK for every language and in every published version, without an API key', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'vittas-sdk-'))
  const files = [
    sdkFile('elysia'),
    'vittas-elysia-0.0.1.tgz',
    `go/${GO_MODULE}/vittasgin/@v/list`,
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

test('tells NuGet the address that it was asked at, also behind a proxy that adds HTTPS', async () => {
  const { app } = setup()
  const ask = async (headers: Record<string, string> = {}) => {
    const answer = await app.fetch(new Request('http://shop.example:4318/sdk/nuget/index.json', { headers }))
    const { resources } = (await answer.json()) as { resources: { '@id': string }[] }
    return resources[0]!['@id']
  }
  expect(await ask()).toBe('http://shop.example:4318/sdk/nuget/')
  expect(await ask({ 'x-forwarded-proto': 'https' })).toBe('https://shop.example:4318/sdk/nuget/')
})

test('serves nothing that is not a file of the SDK', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'vittas-sdk-'))
  await Bun.write(join(folder, 'secret'), 'secret')
  await Bun.write(join(folder, 'sdk/.env'), 'secret')
  await Bun.write(join(folder, 'sdk/go/list'), 'v0.0.1')
  const { app } = setup({ sdkDirectory: join(folder, 'sdk') })
  const paths = [
    'vittas-elysia-0.0.2.tgz',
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

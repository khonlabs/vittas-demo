import { describe, expect, test } from 'bun:test'
import { launchTracedApp } from '@vittas/testing/traced-app'

const APP = `${import.meta.dir}/signals-app.ts`

/** Everything the app sent for one request, after it has stopped */
async function sentAfter(path: string, options: Parameters<typeof launchTracedApp>[1]) {
  await using app = await launchTracedApp(APP, options)
  const { spans } = await app.request(path)
  await app.stop('SIGTERM')
  return { traceId: spans[0]!.traceId, output: app.logs, ...app.collector }
}

describe.each(['bun', 'node'] as const)('logs and metrics on %s', (runtime) => {
  test.concurrent('sends what the app writes to the console, on the step that wrote it', async () => {
    const { traceId, logs, spans, output } = await sentAfter('/console', { runtime })
    const written = logs.filter((log) => log.traceId === traceId)
    expect(written.map(({ level, message }) => [level, message])).toEqual([
      ['info', 'order 42 for Ada'],
      ['error', 'payment failed TypeError: card is undefined'],
      ['debug', "{ password: [Redacted], plan: 'pro' }"],
    ])
    expect(written[1]!.attributes).toMatchObject({
      'exception.type': 'TypeError',
      'exception.message': 'card is undefined',
      'exception.stacktrace': expect.stringContaining('signals-app'),
    })
    // The step is too short to be sent, but its logs need it. The one that logged nothing is still left out.
    expect(spans.map((span) => span.name).toSorted()).toEqual(['GET /console', 'OrdersService.create'])
    const step = spans.find((span) => span.name === 'OrdersService.create')!
    expect(written.every((log) => log.spanId === step.id)).toBe(true)
    expect(logs.find((log) => log.message === 'listening')).toMatchObject({
      traceId: '',
      logger: 'console',
      resource: { 'service.name': 'fixture' },
    })
    expect(output).toContain('order 42 for \u001B[32mAda')
  })

  test.concurrent('sends what pino writes, without what the app told pino to hide', async () => {
    const { traceId, logs } = await sentAfter('/pino', { runtime })
    const [retry, failure, ...rest] = logs.filter((log) => log.traceId === traceId)
    expect(rest).toEqual([])
    expect(retry).toMatchObject({ level: 'warn', message: 'retrying', logger: 'billing' })
    expect(Object.keys(retry!.attributes).toSorted()).toEqual(['card', 'cart', 'orderId'])
    expect(retry!.attributes).toMatchObject({ orderId: '42', card: '[Redacted]' })
    expect(failure).toMatchObject({
      level: 'error',
      message: 'Bank is closed',
      attributes: {
        requestId: 'r1',
        'exception.type': 'Error',
        'exception.message': 'Bank is closed',
        'exception.stacktrace': expect.stringContaining('signals-app'),
      },
    })
  })

  test.concurrent(
    'sends metrics of the process and those that the app made before the SDK started',
    async () => {
      const { metrics } = await sentAfter('/metrics', { runtime })
      const find = (name: string) => metrics.findLast((metric) => metric.name === name)
      expect(find('orders.created')).toMatchObject({ value: 2, attributes: { plan: 'pro' } })
      expect(find('email.duration')).toMatchObject({ value: 5_120, unit: 'ms' })
      expect(find('queue.length')).toMatchObject({ value: 3 })
      expect(find('process.memory.usage')!.value).toBeGreaterThan(10_000_000)
      expect(find('process.cpu.utilization')!.value).toBeWithin(0, 1.01)
      expect(find('nodejs.eventloop.delay.p99')!.value).toBeWithin(0, 5)
      expect(find('process.memory.usage')!.resource['service.instance.id']).toMatch(/:\d+$/)
    },
  )

  test.concurrent(
    'a number with attributes that cannot be sent never fails the work that it is about',
    async () => {
      const { spans, metrics } = await sentAfter('/odd-metrics', { runtime })
      expect(spans[0]!.failed).toBe(false)
      expect(metrics.find(({ attributes }) => attributes.order === '12')).toMatchObject({ value: 4 })
    },
  )

  test.concurrent('says which step took the highest measurements, and leaves out the others', async () => {
    const { traceId, metrics, spans } = await sentAfter('/measured', { runtime })
    const step = spans.find((span) => span.name === 'EmailsService.send')!
    // The step is too short to be sent, but its measurements need it. The one that measured nothing is still left out.
    expect(spans.map((span) => span.name).toSorted()).toEqual(['EmailsService.send', 'GET /measured'])
    const measuredBy = (name: string) =>
      metrics.filter((metric) => metric.name === name).flatMap(({ exemplars }) => exemplars)
    const here = { traceId, spanId: step.id }
    expect(measuredBy('email.duration')).toEqual([900, 50, 40, 30].map((value) => ({ value, ...here })))
    expect(measuredBy('orders.created')).toEqual([{ value: 1, ...here }])
    expect(measuredBy('emails.sent')).toEqual([{ value: 1, ...here }])
    expect(measuredBy('v8js.gc.duration')).toEqual([])
  })

  test.concurrent(
    'sends how long each kind of garbage collection took',
    async () => {
      const env = { NODE_OPTIONS: '--expose-gc' }
      const { metrics } = await sentAfter('/garbage', { runtime, env })
      const collections = metrics.filter((metric) => metric.name === 'v8js.gc.duration')
      const kinds = collections.map(({ attributes }) => attributes['v8js.gc.type'])
      expect(kinds).toContain('minor')
      expect(['minor', 'major', 'incremental', 'weakcb']).toContainValues(kinds)
      const minor = collections[kinds.indexOf('minor')]!
      expect(minor).toMatchObject({ unit: 's' })
      expect(minor.value).toBeWithin(0, 5)
    },
    // The app needs a second and a half, and more when other tests keep the machine busy
    15_000,
  )

  test.concurrent('counts the busy connections of a mysql2 pool and what waits for one, once', async () => {
    const { metrics } = await sentAfter('/metrics', { runtime })
    const pool = { 'db.client.connection.pool.name': 'db:3306/shop' }
    expect(metrics.filter((metric) => metric.name.startsWith('db.client.connection.'))).toMatchObject([
      {
        name: 'db.client.connection.count',
        value: 8,
        attributes: { ...pool, 'db.client.connection.state': 'used' },
      },
      { name: 'db.client.connection.pending_requests', value: 5, attributes: pool },
    ])
  })

  test.concurrent('the text of an error that an app logs has no values of a database in it', async () => {
    const { traceId, logs } = await sentAfter('/refused', { runtime })
    const query = 'Failed query: insert into users values ($1)'
    const written = logs.filter((log) => log.traceId === traceId)
    expect(written.map(({ message }) => message).toSorted()).toEqual([
      query,
      `could not sign up: ${query}`,
      // What an app writes at other levels is its own
      'mail to ada@example.com\nparams: 3',
      'no mail to ?',
    ])
    expect(written.find(({ message }) => message === query)!.attributes).toEqual({
      reason: `refused: ${query}`,
    })
  })

  test.concurrent('an app can turn logs and metrics off and still send its traces', async () => {
    const env = { OTEL_LOGS_EXPORTER: 'none', OTEL_METRICS_EXPORTER: 'none' }
    const { logs, metrics, spans } = await sentAfter('/console', { runtime, env })
    expect(spans.map((span) => span.name)).toEqual(['GET /console'])
    expect([logs, metrics]).toEqual([[], []])
  })
})

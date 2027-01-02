import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { LogFilter } from '@vittas/contracts'
import { windowOf } from '@vittas/core'
import {
  createTestDatabases,
  exceptionIn,
  logLine,
  requestSpan,
  storeLogs,
  storeTrace,
} from '@vittas/testing'
import { logPageOf, logVolumeOf, selectLogs, traceLogsOf, withErrors } from './logs'

const PROJECT = crypto.randomUUID()
const NOW = Date.now()
const TRACE = 'a'.repeat(32)

let db: Awaited<ReturnType<typeof createTestDatabases>>

const select = (filter: LogFilter & { service?: string } = {}) =>
  selectLogs(db.clickhouse, PROJECT, filter, windowOf('1h'))
const messagesOf = async (filter: LogFilter & { service?: string }) =>
  (await logPageOf(select(filter))).items.map(({ message }) => message)

beforeAll(async () => {
  db = await createTestDatabases()
  await storeLogs(db.clickhouse, PROJECT, [
    logLine({ timeMs: NOW - 4000, level: 'debug', message: 'Cache miss' }),
    logLine({ timeMs: NOW - 3000.5, message: 'Paying', traceId: TRACE, spanId: 'b'.repeat(16) }),
    logLine({
      timeMs: NOW - 3000.4,
      level: 'error',
      message: 'Payment failed: 100% of retries used',
      logger: 'PaymentsService',
      traceId: TRACE,
      spanId: 'b'.repeat(16),
      attributes: { orderId: 'ORD-42', 'exception.type': 'TimeoutError' },
    }),
    logLine({
      timeMs: NOW - 1000,
      level: 'warn',
      message: 'Slow query',
      service: 'worker',
      environment: 'staging',
    }),
    logLine({ timeMs: NOW - 5 * 3_600_000, message: 'From this morning' }),
  ])
  await storeLogs(db.clickhouse, crypto.randomUUID(), [logLine({ message: 'Another project' })])
})
afterAll(() => db.drop())

test('the newest logs come first, also within the same millisecond, and only from this project and range', async () => {
  const page = await logPageOf(select())
  expect(page).toMatchObject({ total: 4, start: 0, next: null })
  expect(page.items.map(({ message }) => message)).toEqual([
    'Slow query',
    'Payment failed: 100% of retries used',
    'Paying',
    'Cache miss',
  ])
  expect(page.items[0]).toMatchObject({ service: 'worker', environment: 'staging' })
  expect(page.items[1]).toMatchObject({
    ts: expect.closeTo(NOW - 3000.4, 2),
    level: 'error',
    service: 'shop',
    environment: 'production',
    logger: 'PaymentsService',
    traceId: TRACE,
    attributes: { orderId: 'ORD-42' },
  })
})

test('search finds text in the message, the attributes and the logger, whatever its case, and treats % as text', async () => {
  const failed = ['Payment failed: 100% of retries used']
  expect(await messagesOf({ q: 'payment FAILED' })).toEqual(failed)
  expect(await messagesOf({ q: 'ord-42' })).toEqual(failed)
  expect(await messagesOf({ q: 'paymentsservice' })).toEqual(failed)
  expect(await messagesOf({ q: '%' })).toEqual(failed)
  expect(await messagesOf({ q: 'nothing like this' })).toEqual([])
})

test('a whole trace ID finds every log of that request, and a part of one is only text', async () => {
  expect(await messagesOf({ q: TRACE.toUpperCase() })).toEqual([
    'Payment failed: 100% of retries used',
    'Paying',
  ])
  expect(await messagesOf({ q: TRACE.slice(0, 8) })).toEqual([])
})

test('a log leads to the error of its request, first to one in the step that wrote it', async () => {
  const project = crypto.randomUUID()
  const request = requestSpan({ failed: true })
  const { traceId } = request
  const step = (spanId: string, fn: string, type: string) =>
    requestSpan({
      traceId,
      spanId,
      parentSpanId: request.spanId,
      kind: 'internal',
      layer: 'provider',
      failed: true,
      exceptions: [exceptionIn(fn, `${fn} failed`, type)],
    })
  await storeTrace(db.clickhouse, project, [
    request,
    step('c'.repeat(16), 'reserve', 'StockError'),
    step('d'.repeat(16), 'charge', 'CardError'),
  ])
  await storeLogs(db.clickhouse, project, [
    logLine({ timeMs: NOW - 3000, message: 'Started', traceId, spanId: request.spanId }),
    logLine({ timeMs: NOW - 2000, message: 'Charging', traceId, spanId: 'd'.repeat(16) }),
    logLine({ timeMs: NOW - 1000, message: 'Healthy request', traceId: 'e'.repeat(32) }),
    logLine({ timeMs: NOW - 500, message: 'Outside a request' }),
  ])
  const page = await logPageOf(selectLogs(db.clickhouse, project, {}, windowOf('1h')))
  const { items } = await withErrors(db.clickhouse, project, page)
  expect(Object.fromEntries(items.map((log) => [log.message, log.requestError?.type ?? null]))).toEqual({
    'Outside a request': null,
    'Healthy request': null,
    Charging: 'CardError',
    Started: expect.stringMatching(/^(Stock|Card)Error$/),
  })
})

test('a level also shows everything more serious, and filters combine', async () => {
  expect(await messagesOf({ level: 'warn' })).toEqual(['Slow query', 'Payment failed: 100% of retries used'])
  expect(await messagesOf({ level: 'warn', service: 'worker' })).toEqual(['Slow query'])
})

test('the chart counts the same logs as the list, with warnings and errors apart', async () => {
  const { buckets } = await logVolumeOf(select(), windowOf('1h'))
  const sum = (key: 'count' | 'warnings' | 'errors') => buckets.reduce((total, b) => total + b[key], 0)
  expect([sum('count'), sum('warnings'), sum('errors')]).toEqual([4, 1, 1])
})

test('a trace shows what it wrote from start to end', async () => {
  const { total, items } = await traceLogsOf(db.clickhouse, PROJECT, TRACE)
  expect(total).toBe(2)
  expect(items.map(({ message }) => message)).toEqual(['Paying', 'Payment failed: 100% of retries used'])
})

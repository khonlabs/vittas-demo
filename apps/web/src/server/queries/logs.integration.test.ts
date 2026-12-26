import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { LogFilter } from '@vitthas/contracts'
import { windowOf } from '@vitthas/core'
import { createTestDatabases, logLine, storeLogs } from '@vitthas/testing'
import { logPageOf, logVolumeOf, selectLogs, traceLogsOf } from './logs'

const PROJECT = crypto.randomUUID()
const NOW = Date.now()
const TRACE = 'a'.repeat(32)

let db: Awaited<ReturnType<typeof createTestDatabases>>

const select = (filter: LogFilter & { service?: string } = {}) =>
  selectLogs(db.clickhouse, PROJECT, filter, windowOf('1h'))
const messagesOf = async (filter: LogFilter & { service?: string }) =>
  (await logPageOf(select(filter), 1)).items.map(({ message }) => message)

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
    logLine({ timeMs: NOW - 1000, level: 'warn', message: 'Slow query', service: 'worker' }),
    logLine({ timeMs: NOW - 5 * 3_600_000, message: 'From this morning' }),
  ])
  await storeLogs(db.clickhouse, crypto.randomUUID(), [logLine({ message: 'Another project' })])
})
afterAll(() => db.drop())

test('the newest logs come first, also within the same millisecond, and only from this project and range', async () => {
  const page = await logPageOf(select(), 1)
  expect(page).toMatchObject({ total: 4, page: 1 })
  expect(page.items.map(({ message }) => message)).toEqual([
    'Slow query',
    'Payment failed: 100% of retries used',
    'Paying',
    'Cache miss',
  ])
  expect(page.items[1]).toMatchObject({
    ts: expect.closeTo(NOW - 3000.4, 2),
    level: 'error',
    service: 'shop',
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

import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { AssembledTrace } from '@vittas/core'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  logLine,
  requestSpan,
  storeLogs,
  storeTrace,
} from '@vittas/testing'
import { errorDetailOf } from './errors'

const MINUTE = 60_000
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>
let projectId: string

beforeAll(async () => {
  db = await createTestDatabases()
  projectId = (await createTestProject(db.postgres)).project.id
})
afterAll(() => db.drop())

const detailOf = ({ exceptions }: AssembledTrace) => errorDetailOf(db, projectId, exceptions[0]!.fingerprint)

test('shows where it happened, and whether the requests with it really failed', async () => {
  const handled = (path: string, more: Partial<Parameters<typeof requestSpan>[0]> = {}) =>
    storeTrace(db.clickhouse, projectId, [
      requestSpan({
        service: 'mailer',
        startMs: NOW - 10 * MINUTE,
        attributes: { 'http.route': path },
        exceptions: [exceptionIn('sendMail')],
        ...more,
      }),
    ])
  await handled('/invite')
  await handled('/invite', { serviceVersion: '1.1.0', failed: true })
  const latest = await handled('/welcome', { serviceVersion: '1.1.0', environment: 'staging' })
  // The same request entered the system through another service, which has an outcome of its own
  await storeTrace(db.clickhouse, projectId, [
    requestSpan({ service: 'gateway', traceId: latest.traceId, startMs: NOW - 10 * MINUTE, failed: true }),
  ])

  const detail = await detailOf(latest)
  expect(detail?.requests).toEqual({ total: 3, failed: 1 })
  expect(detail?.occurrences).toMatchObject({
    count: 3,
    environments: [
      { value: 'production', count: 2 },
      { value: 'staging', count: 1 },
    ],
    versions: [
      { value: '1.1.0', count: 2 },
      { value: '1.0.0', count: 1 },
    ],
    routes: [
      { method: 'GET', path: '/invite', count: 2 },
      { method: 'GET', path: '/welcome', count: 1 },
    ],
  })
})

test('the chart has every occurrence that the number next to it counts, also the oldest', async () => {
  const at = (minutesAgo: number) =>
    storeTrace(db.clickhouse, projectId, [
      requestSpan({
        service: 'nightly',
        startMs: Date.now() - minutesAgo * MINUTE,
        failed: true,
        exceptions: [exceptionIn('cleanUp')],
      }),
    ])
  await at(24 * 60 + 1)
  await at(24 * 60 - 1)
  const { group, buckets } = (await detailOf(await at(1)))!
  expect(group.count).toBe(2)
  expect(buckets.reduce((sum, { count }) => sum + count, 0)).toBe(2)
})

test('tells how often nothing caught it, and which process the latest one ran in', async () => {
  const thrown = (minutesAgo: number, uptimeMs: number, uncaught = true) =>
    storeTrace(db.clickhouse, projectId, [
      requestSpan({
        service: 'importer',
        kind: 'internal',
        name: 'App process',
        layer: 'provider',
        startMs: NOW - minutesAgo * MINUTE,
        failed: true,
        attributes: { 'fw.uncaught': String(uncaught) },
        exceptions: [
          { ...exceptionIn('connect'), process: { host: 'importer-2', runtime: 'bun 1.5.0', uptimeMs } },
        ],
      }),
    ])
  await thrown(9, 90_000)
  await thrown(8, 60_000, false)
  const latest = await thrown(7, 1500)
  expect(await detailOf(latest)).toMatchObject({
    occurrences: { count: 3, uncaught: 2 },
    process: { host: 'importer-2', runtime: 'bun 1.5.0', uptimeMs: 1500 },
    requests: { total: 1, failed: 1 },
  })
})

test('shows what the request wrote until the error, and nothing of other requests', async () => {
  const startMs = NOW - 3 * MINUTE
  const request = requestSpan({
    service: 'exporter',
    startMs,
    failed: true,
    exceptions: [exceptionIn('writeRow')],
  })
  const stored = await storeTrace(db.clickhouse, projectId, [request])
  const line = (message: string, afterMs: number, traceId: string | null = request.traceId) =>
    logLine({ service: 'exporter', message, traceId, timeMs: startMs + afterMs })
  await storeLogs(db.clickhouse, projectId, [
    line('Opened the file', 1),
    line('Reading row 7', 2),
    line('Request failed', 500),
    line('Another request', 1, 'f'.repeat(32)),
    line('Started', 1, null),
  ])
  const detail = await detailOf(stored)
  expect(detail?.logsBefore.map((log) => log.message)).toEqual(['Opened the file', 'Reading row 7'])
})

test('outside a request, shows what the same service wrote right before the error', async () => {
  const startMs = NOW - 2 * MINUTE
  const job = requestSpan({
    service: 'cleaner',
    kind: 'client',
    name: 'DELETE sessions',
    layer: 'db',
    startMs,
    failed: true,
    attributes: { 'http.request.method': '', 'http.route': '' },
    exceptions: [exceptionIn('cleanUp')],
  })
  const stored = await storeTrace(db.clickhouse, projectId, [job])
  expect(stored.requests).toEqual([])
  const line = (message: string, secondsBefore: number, more = {}) =>
    logLine({ service: 'cleaner', message, timeMs: startMs - secondsBefore * 1000, ...more })
  await storeLogs(db.clickhouse, projectId, [
    line('Yesterday', 24 * 3600),
    line('Cleaning up', 5),
    line('Serving a request', 4, { traceId: 'e'.repeat(32) }),
    line('Other version', 3, { serviceVersion: '0.9.0' }),
  ])
  const detail = await detailOf(stored)
  expect(detail).toMatchObject({ requests: { total: 0, failed: 0 }, traces: [] })
  expect(detail?.logsBefore.map((log) => log.message)).toEqual(['Cleaning up'])
})

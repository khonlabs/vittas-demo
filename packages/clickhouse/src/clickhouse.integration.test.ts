import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { cp, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type AssembledTrace, assembleTrace, dayOf, type Span } from '@vittas/core'
import { connectClickHouse, isInvalidData, isTooSlow } from './client'
import { selectErrorGroups } from './error-groups'
import { compiled, longList, percentiles, rawAs } from './expressions'
import { migrateClickHouse } from './migrate'
import { removeTelemetry } from './remove-telemetry'
import { toLogRows, toMetricRows, toRows } from './rows'
import { storedBytes, storedRecords, usageByDay } from './usage'

/* Needs the databases from `bun run infra`. Uses its own database, so your development data is not touched. */

const OPTIONS = { url: 'http://localhost:8123', username: 'vittas', password: 'vittas' }
const DATABASE = `test_${crypto.randomUUID().replaceAll('-', '')}`
const PROJECT = '0197b1a0-0000-7000-8000-000000000001'
const MIGRATIONS = join(import.meta.dir, '../migrations')

const admin = connectClickHouse({ ...OPTIONS, database: 'default' })
const db = connectClickHouse({ ...OPTIONS, database: DATABASE })
const databases = [DATABASE]

/** A database from before one migration */
async function databaseBefore(migration: string) {
  const migrations = await mkdtemp(join(tmpdir(), 'vittas-older-'))
  await cp(MIGRATIONS, migrations, { recursive: true, filter: (source) => !source.endsWith(migration) })
  const database = `${DATABASE}_before_${migration.slice(0, 4)}`
  databases.push(database)
  await admin.client.command({ query: `CREATE DATABASE ${database}` })
  const old = connectClickHouse({ ...OPTIONS, database })
  await migrateClickHouse(old.client, migrations)
  return old
}

const root: Span = {
  traceId: 'a'.repeat(32),
  spanId: 'b'.repeat(16),
  parentSpanId: null,
  hasRemoteParent: false,
  instance: 'shop-1',
  name: 'GET /orders',
  kind: 'server',
  startMs: Date.now() - 60_000 + 0.25,
  durationMs: 100,
  service: 'shop',
  serviceVersion: '1.2.0',
  environment: 'default',
  framework: 'express',
  layer: 'request',
  native: 'HTTP request',
  failed: true,
  statusMessage: '',
  attributes: { 'http.request.method': 'GET', 'http.route': '/orders', 'http.response.status_code': '500' },
  exceptions: [
    {
      type: 'Error',
      message: "it's 'quoted'",
      stacktrace: 'Error\n    at list (/srv/src/orders.ts:3:1)',
      process: { host: 'shop-1', runtime: 'node 22.15.0', uptimeMs: 5000 },
    },
  ],
}

const insert = async (trace: AssembledTrace, keep = true) => {
  const rows = toRows(
    PROJECT,
    trace,
    keep ? { keep: true, reason: 'baseline' } : { keep: false, reason: null },
  )
  await db.insert('requests', rows.requests)
  await db.insert('spans', rows.spans)
  await db.insert('exceptions', rows.exceptions)
}

beforeAll(async () => {
  await admin.client.command({ query: `CREATE DATABASE ${DATABASE}` })
  await migrateClickHouse(db.client, MIGRATIONS)
  await insert(
    assembleTrace([
      root,
      {
        ...root,
        spanId: 'c'.repeat(16),
        parentSpanId: root.spanId,
        kind: 'client',
        layer: 'db',
        durationMs: 40,
        exceptions: [],
      },
    ]),
  )
  await insert(
    assembleTrace([
      {
        ...root,
        traceId: 'd'.repeat(32),
        durationMs: 300,
        failed: false,
        attributes: { ...root.attributes, 'http.response.status_code': '200' },
        exceptions: [],
      },
    ]),
    false,
  )
})

afterAll(async () => {
  for (const database of databases)
    await admin.client.command({ query: `DROP DATABASE IF EXISTS ${database}` })
  await Promise.all([admin.close(), db.close()])
})

test('running migrate again does nothing', async () =>
  expect(await migrateClickHouse(db.client, MIGRATIONS)).toEqual([]))

test('a TTL from an older version is removed, because the worker decides what to delete', async () => {
  await db.client.command({ query: 'ALTER TABLE spans MODIFY TTL toDateTime(start_time) + INTERVAL 30 DAY' })
  await db.client.command({ query: `DELETE FROM schema_migrations WHERE name LIKE '0009%'` })
  await migrateClickHouse(db.client, MIGRATIONS)
  const tables = await db.client.query({
    query: `SELECT name FROM system.tables WHERE database = currentDatabase() AND engine_full LIKE '% TTL %'`,
    format: 'JSONEachRow',
  })
  expect(await tables.json()).toEqual([])
})

test('rows read back exactly as written', async () => {
  const [request] = await db.query
    .table('requests')
    .select(['trace_id', 'duration_ms', 'stream_ms', 'layers', 'sampled', 'failed', 'status_code'])
    .where('project_id', 'eq', PROJECT)
    .where('trace_id', 'eq', root.traceId)
    .execute()
  expect(request).toEqual({
    trace_id: root.traceId,
    duration_ms: 100,
    stream_ms: null,
    layers: { request: 60, db: 40 },
    sampled: true,
    failed: true,
    status_code: 500,
  })
  const [exception] = await db.query.table('exceptions').select(['message', 'stack']).execute()
  expect(exception).toEqual({
    message: "it's 'quoted'",
    stack: [{ fn: 'list', file: 'src/orders.ts', line: 3, inApp: true }],
  })
})

test('a trace that sampling dropped is still counted, but has no spans', async () => {
  const spans = await db.query.table('spans').select(['trace_id', 'start_time']).execute()
  expect(new Set(spans.map((s) => s.trace_id))).toEqual(new Set([root.traceId]))
  expect(spans[0]?.start_time).toEndWith('250')
  const [stats] = await db.client
    .query({
      query: 'SELECT sum(requests) AS requests, sum(failures) AS failures FROM request_stats_1m',
      format: 'JSONEachRow',
    })
    .then((r) => r.json<Record<string, unknown>>())
  expect(stats).toEqual({ requests: 2, failures: 1 })
})

test('service_versions remembers the versions seen', async () => {
  const rows = await db.query
    .table('service_versions')
    .final()
    .select(['service', 'service_version', 'framework'])
    .execute()
  expect(rows).toEqual([{ service: 'shop', service_version: '1.2.0', framework: 'express' }])
})

test('writing the same batch again with the same token does not raise the numbers, not even per-minute stats', async () => {
  const again = assembleTrace([{ ...root, traceId: 'e'.repeat(32), service: 'retry' }])
  const { requests } = toRows(PROJECT, again, { keep: false, reason: null })
  const count = async (table: 'requests' | 'request_stats_1m', column: string) => {
    const query = `SELECT ${column} AS total FROM ${table} WHERE service = 'retry'`
    const result = await db.client.query({ query, format: 'JSONEachRow' })
    return (await result.json<{ total: number }>())[0]?.total
  }
  await Promise.all([1, 2].map(() => db.insert('requests', requests, { token: 'same' })))
  await db.insert('requests', requests, { token: 'same' })
  expect([await count('requests', 'count()'), await count('request_stats_1m', 'sum(requests)')]).toEqual([
    1, 1,
  ])
  await db.insert('requests', requests)
  expect(await count('requests', 'count()')).toBe(2)
})

test('data of the wrong type is not mistaken for a database outage', async () => {
  const { requests } = toRows(PROJECT, assembleTrace([root]), { keep: false, reason: null })
  const wrong = [{ ...requests[0]!, duration_ms: 'very slow' as never }]
  expect(isInvalidData(await db.insert('requests', wrong).catch((error) => error))).toBe(true)
  const offline = connectClickHouse({ ...OPTIONS, url: 'http://localhost:1', database: DATABASE })
  expect(isInvalidData(await offline.insert('requests', requests).catch((error) => error))).toBe(false)
})

test('a group of errors knows its first and latest occurrence, even when traces arrive out of order', async () => {
  const at = (startMs: number, serviceVersion: string, traceId: string) =>
    insert(assembleTrace([{ ...root, startMs, serviceVersion, traceId, service: 'late' }]))
  const start = root.startMs - 3_600_000
  await at(start + 2000, '1.1.0', '2'.repeat(32))
  await at(start, '1.0.0', '1'.repeat(32))
  await at(start + 1000, '1.0.0', '3'.repeat(32))

  const groups = await selectErrorGroups(db.query).execute()
  expect(groups).toHaveLength(2)
  expect(groups.find((group) => group.latest_occurrence.service === 'late')).toMatchObject({
    project_id: PROJECT,
    first_seen: Math.floor(start + 100),
    last_seen: Math.floor(start + 2100),
    first_occurrence: { environment: 'default', service_version: '1.0.0' },
    latest_occurrence: { trace_id: '2'.repeat(32), service_version: '1.1.0', type: 'Error', method: 'GET' },
  })
})

test('errors and versions whose text PostgreSQL refuses are gone after the update, and the others are still there', async () => {
  const old = await databaseBefore('0010_unreadable_text.sql')
  const [exception] = root.exceptions
  const received = [
    assembleTrace([root]),
    assembleTrace([{ ...root, exceptions: [{ ...exception!, message: 'invalid byte \0' }] }]),
    assembleTrace([{ ...root, serviceVersion: '1.\0', exceptions: [{ ...exception!, message: 'boom' }] }]),
  ].map((trace) => toRows(PROJECT, trace, { keep: false, reason: null }))
  for (const { requests, exceptions } of received) {
    await old.insert('requests', requests)
    await old.insert('exceptions', exceptions)
  }

  expect(await migrateClickHouse(old.client, MIGRATIONS)).toEqual(['0010_unreadable_text.sql'])
  const groups = await selectErrorGroups(old.query).execute()
  expect(groups.map((group) => group.latest_occurrence.message)).toEqual(["it's 'quoted'"])
  // No page or alert can show an error that is in no group
  const errors = await old.query.table('exceptions').select(['message']).execute()
  expect(errors).toEqual([{ message: "it's 'quoted'" }])
  const versions = await old.query
    .table('service_versions')
    .select(['service_version'])
    .groupBy('service_version')
    .execute()
  expect(versions).toEqual([{ service_version: '1.2.0' }])
  await old.close()
})

test('the counts per minute of an older version go on during and after the update', async () => {
  const old = await databaseBefore('0015_only_counts_per_minute.sql')
  const store = (startMs: number) =>
    old.insert(
      'requests',
      toRows(PROJECT, assembleTrace([{ ...root, startMs }]), { keep: false, reason: null }).requests,
    )
  await store(root.startMs - 3_600_000)
  await store(root.startMs)

  // The receiver stores all the time, so also between any two steps of the update
  const command = old.client.command.bind(old.client)
  const steps = spyOn(old.client, 'command').mockImplementation(async (step) => {
    const done = await command(step)
    await store(root.startMs)
    return done
  })
  expect(await migrateClickHouse(old.client, MIGRATIONS)).toEqual(['0015_only_counts_per_minute.sql'])
  const during = steps.mock.calls.length
  steps.mockRestore()
  await store(root.startMs)
  const counts = await old.client.query({
    query: 'SELECT sum(requests) AS requests FROM request_stats_1m GROUP BY minute ORDER BY minute',
    format: 'JSONEachRow',
  })
  expect(await counts.json()).toEqual([{ requests: 1 }, { requests: during + 2 }])
  await old.close()
})

describe('percentiles', () => {
  const LEVELS = [0.5, 0.95, 0.99]
  /** The largest distance from the exact percentiles, as a share of them, over groups of made up durations */
  const errorFor = async (durations: string) => {
    const result = await db.client.query({
      query: `
        SELECT ${percentiles(LEVELS, 'ms')} AS estimated, quantilesExact(${LEVELS.join(', ')})(ms) AS exact
        FROM (${durations}) GROUP BY requests`,
      format: 'JSONEachRow',
    })
    const groups = await result.json<{ estimated: number[]; exact: number[] }>()
    return Math.max(
      ...groups.flatMap(({ estimated, exact }) => exact.map((ms, at) => Math.abs(estimated[at]! / ms - 1))),
    )
  }

  test('of any number of requests are within 1% of the exact ones, also of a single one', async () => {
    const error = await errorFor(`
      SELECT intDiv(number, 200) AS requests, exp(cityHash64(number) % 1000 / 100) AS ms
      FROM numbers(200 * 200) WHERE number % 200 < requests`)
    expect(error).toBeLessThan(0.01)
  })

  test('are durations that requests had, also when almost one in twenty waits for a timeout', async () => {
    const error = await errorFor(`
      SELECT 0 AS requests, if(number % 1000 < 49, 10000, 20 + cityHash64(number) % 100) AS ms FROM numbers(100000)`)
    expect(error).toBeLessThan(0.01)
  })
})

test('a list of 3,000 IDs fits in one query, and leaving out every ID of a list works too', async () => {
  const traces = (operator: 'in' | 'notIn', ids: string[]) =>
    db.query
      .table('requests')
      .select(['trace_id'])
      .where('project_id', 'eq', PROJECT)
      .where('trace_id', 'in', [root.traceId, 'd'.repeat(32)])
      .where(longList('trace_id', operator, ids))
      .execute()
  const ids = [...Array.from({ length: 2999 }, (_, i) => String(i).padStart(32, '0')), root.traceId]
  expect(await traces('in', ids)).toEqual([{ trace_id: root.traceId }])
  expect(await traces('notIn', ids)).toEqual([{ trace_id: 'd'.repeat(32) }])
  expect(await traces('in', [])).toEqual([])
  expect(await traces('notIn', [])).toHaveLength(2)
})

describe('usage', () => {
  const OTHER = '0197b1a0-0000-7000-8000-000000000002'
  const today = () => dayOf(Date.now())
  const usageOf = async (projectId: string) => {
    const rows = await db.query
      .table('usage_1d')
      .select(['day', 'kind', 'service', 'route', storedRecords, storedBytes])
      .where('project_id', 'eq', projectId)
      .groupBy(['day', 'kind', 'service', 'route'])
      .orderBy('kind')
      .execute()
    return rows.map(({ total_records: records, total_bytes: bytes, ...row }) => ({ ...row, records, bytes }))
  }
  /** One request or job with a query inside. `token` makes the three writes one batch, as in ingest. */
  const store = (overrides: Partial<Span>, { keep = true, token = '' } = {}) => {
    const entry = { ...root, traceId: crypto.randomUUID().replaceAll('-', ''), ...overrides }
    const query = { ...entry, spanId: 'c'.repeat(16), parentSpanId: entry.spanId, exceptions: [] }
    const trace = assembleTrace([entry, { ...query, kind: 'client', layer: 'db', attributes: {} }])
    const rows = toRows(OTHER, trace, keep ? { keep, reason: 'baseline' } : { keep: false, reason: null })
    const options = token ? { token } : undefined
    const write = async () => {
      await db.insert('spans', rows.spans, options)
      await db.insert('exceptions', rows.exceptions, options)
      await db.insert('requests', rows.requests, options)
    }
    return { write }
  }
  afterEach(() => removeTelemetry(db, [OTHER]))

  test('counts every request, job, error and span on the day it arrives, for the route it belongs to', async () => {
    // Happened days ago, such as data that waited in the app while Vittas was down
    await store({ startMs: Date.now() - 5 * 86_400_000 }).write()
    const job = { service: 'mailer', kind: 'consumer', layer: 'job', name: 'send' } as const
    await store({ ...job, exceptions: [], attributes: {} }).write()
    const rows = await usageOf(OTHER)
    expect(rows).toMatchObject([
      { day: today(), kind: 'error', service: 'shop', route: '/orders', records: 1 },
      { day: today(), kind: 'job', service: 'mailer', records: 1 },
      { day: today(), kind: 'request', service: 'shop', route: '/orders', records: 1 },
      { day: today(), kind: 'span', records: 2 },
      { day: today(), kind: 'span', records: 2 },
    ])
    for (const { bytes } of rows) expect(bytes).toBeGreaterThan(50)
  })

  test('spans that sampling dropped take no space, but their request still does', async () => {
    await store({ failed: false, exceptions: [] }, { keep: false }).write()
    expect(await usageOf(OTHER)).toMatchObject([{ kind: 'request', records: 1 }])
  })

  test('writing a batch again after a lost answer does not count it twice', async () => {
    const { write } = store({}, { token: 'usage' })
    await write()
    const once = await usageOf(OTHER)
    await write()
    expect(await usageOf(OTHER)).toEqual(once)
    expect(once.map(({ records }) => records)).toEqual([1, 1, 2])
  })

  test('counts logs and metrics, which belong to no route', async () => {
    const source = { service: 'shop', serviceVersion: '', environment: '', attributes: {} }
    const timeMs = Date.now()
    const line = { ...source, timeMs, level: 'info', logger: '', message: 'Order created' } as const
    await db.insert('logs', toLogRows(OTHER, [{ ...line, traceId: root.traceId, spanId: root.spanId }]))
    const point = { ...source, timeMs, metric: 'queue.length', description: '', unit: '', instance: '' }
    const value = {
      scope: '',
      cumulative: false,
      startMs: 0,
      value: 3,
      count: 0,
      sum: 0,
      buckets: new Map(),
      exemplars: [],
    }
    await db.insert('metric_points', toMetricRows(OTHER, [{ ...point, ...value, kind: 'gauge' }]))
    expect(await usageOf(OTHER)).toMatchObject([
      { day: today(), kind: 'log', service: 'shop', route: '', records: 1 },
      { day: today(), kind: 'metric', service: 'shop', route: '', records: 1 },
    ])
  })

  test('longer text takes more space', async () => {
    await store({ statusMessage: '' }).write()
    const [short] = await usageByDay(db, [OTHER])
    await removeTelemetry(db, [OTHER])
    await store({ statusMessage: 'x'.repeat(1000) }).write()
    const [long] = await usageByDay(db, [OTHER])
    expect(long!.bytes - short!.bytes).toBeGreaterThanOrEqual(1000)
  })

  test('deleting a project deletes its usage, and nothing stored means no days', async () => {
    await store({}).write()
    expect(await usageByDay(db, [OTHER])).toMatchObject([{ day: today(), records: 4 }])
    await removeTelemetry(db, [OTHER])
    expect(await usageByDay(db, [OTHER])).toEqual([])
    expect(await usageByDay(db, [])).toEqual([])
  })
})

test('the database stops working on a question when nobody waits for its answer any more', async () => {
  const impatient = connectClickHouse(
    { ...OPTIONS, database: DATABASE },
    { queryMs: 1_000, insertMs: 10_000 },
  )
  const endless = '(SELECT sum(sipHash64(number)) FROM numbers(1000000000000) SETTINGS max_threads = 1)'
  const questions = [
    impatient.query
      .table('requests')
      .select([rawAs(endless, 'hash')])
      .execute(),
    impatient.query.query(
      compiled`SELECT sum(sipHash64(number)) FROM numbers(1000000000000) SETTINGS max_threads = 1`,
    ),
  ]
  const errors = await Promise.all(questions.map((question) => question.catch((error: unknown) => error)))
  expect(errors.map(isTooSlow)).toEqual([true, true])
  await Bun.sleep(500)
  const running = await db.client.query({
    query: `
      SELECT query FROM system.processes
      WHERE current_database = currentDatabase() AND query_id != queryID() AND query LIKE '%sipHash64%'`,
    format: 'JSONEachRow',
  })
  expect(await running.json()).toEqual([])
  await impatient.close()
})

test('an export may take longer than a question, as long as rows keep coming', async () => {
  const impatient = connectClickHouse({ ...OPTIONS, database: DATABASE }, { queryMs: 600, insertMs: 10_000 })
  const { stream } = await impatient.client.exec({
    query: 'SELECT sleepEachRow(0.25) FROM numbers(6) SETTINGS max_block_size = 1 FORMAT JSONEachRow',
    clickhouse_settings: { wait_end_of_query: 0, http_response_buffer_size: '0' } as never,
  })
  let text = ''
  for await (const part of stream) text += part
  expect(text.trim().split('\n')).toHaveLength(6)
  await impatient.close()
})

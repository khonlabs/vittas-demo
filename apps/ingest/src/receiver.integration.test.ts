import { afterAll, beforeAll, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { type LogsRecord, toLogRows } from '@vittas/clickhouse'
import { createLogger } from '@vittas/runtime'
import { API_KEY_HEADER } from '@vittas/semantics'
import { createTestDatabases, createTestProject, startIngest } from '@vittas/testing'
import { BatchWriter } from './pipeline/batch-writer'
import { HeldBytes } from './pipeline/held-bytes'

/* The receiver with real databases */

let db: Awaited<ReturnType<typeof createTestDatabases>>
let projectId: string
let apiKey: string

beforeAll(async () => {
  db = await createTestDatabases()
  const created = await createTestProject(db.postgres)
  projectId = created.project.id
  apiKey = created.apiKey.secret
})
afterAll(() => db.drop())

const storedMessages = async () => {
  const rows = await db.clickhouse.query
    .table('logs')
    .where('project_id', 'eq', projectId)
    .select(['message'])
    .orderBy('message')
    .execute()
  return rows.map(({ message }) => message)
}

test('a row that the database refuses is skipped, and every other one of its batch is stored once', async () => {
  const messages = Array.from({ length: 9 }, (_, i) => `line ${i}`)
  const source = { service: 'shop', serviceVersion: '', environment: 'default' }
  const line = {
    ...source,
    timeMs: Date.now(),
    level: 'info',
    logger: '',
    traceId: null,
    spanId: null,
  } as const
  const logs = toLogRows(
    projectId,
    messages.map((message) => ({ ...line, message, attributes: {} })),
  )
  const refused: LogsRecord = { ...logs[4]!, time: 'yesterday' }
  const errors: string[] = []
  const log = { ...createLogger('test'), error: (message: string) => void errors.push(message) }
  const writer = new BatchWriter(db.clickhouse, log, new HeldBytes(1024 ** 3))
  writer.add(projectId, { logs: logs.with(4, refused) })
  await writer.flush()
  expect(await storedMessages()).toEqual(messages.toSpliced(4, 1))
  expect(errors).toEqual(['ClickHouse rejected this row, skipping it'])
})

test('an upload that stalls does not keep the process from writing what it has before Docker kills it', async () => {
  const { endpoint, stop } = await startIngest(db.env)
  const { port } = new URL(endpoint)
  const stalled = connect({ host: 'localhost', port: Number(port) })
  stalled.on('error', () => {})
  stalled.write(
    `POST /v1/logs HTTP/1.1\r\nHost: localhost\r\n${API_KEY_HEADER}: ${apiKey}\r\nContent-Length: 1000\r\n\r\n{`,
  )
  const logRecords = [{ timeUnixNano: `${Date.now()}000000`, body: { stringValue: 'last words' } }]
  const answer = await fetch(`${endpoint}/v1/logs`, {
    method: 'POST',
    headers: { [API_KEY_HEADER]: apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords }] }] }),
  })
  expect(answer.status).toBe(200)
  const start = Date.now()
  await stop()
  stalled.destroy()
  expect(Date.now() - start).toBeLessThan(10_000)
  expect(await storedMessages()).toContain('last words')
}, 60_000)

test('uploads count from the moment that they are on their way, and a project that fills the memory with them only stops itself', async () => {
  const MB = 1024 * 1024
  const other = await createTestProject(db.postgres, 'Other')
  const { endpoint, stop } = await startIngest({ ...db.env, INGEST_MEMORY_MB: '64' })
  const { port } = new URL(endpoint)
  const uploads = Array.from({ length: 20 }, () => {
    const upload = connect({ host: 'localhost', port: Number(port) })
    upload.on('error', () => {})
    upload.write(
      `POST /v1/logs HTTP/1.1\r\nHost: localhost\r\n${API_KEY_HEADER}: ${apiKey}\r\nContent-Length: ${12 * MB}\r\n\r\n{`,
    )
    return upload
  })
  const send = async (key: string) => {
    const headers = { [API_KEY_HEADER]: key, 'content-type': 'application/json' }
    const message = 'x'.repeat(3 * MB)
    const body = JSON.stringify({
      resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: { stringValue: message } }] }] }],
    })
    return (await fetch(`${endpoint}/v1/logs`, { method: 'POST', headers, body })).status
  }
  await Bun.sleep(1_000)
  const whileFull = [await send(apiKey), await send(other.apiKey.secret)]
  for (const upload of uploads) upload.destroy()
  await Bun.sleep(1_000)
  const after = await send(apiKey)
  await stop()
  expect({ whileFull, after }).toEqual({ whileFull: [503, 200], after: 200 })
}, 60_000)

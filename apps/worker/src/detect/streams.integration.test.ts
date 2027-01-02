import { afterAll, beforeAll, expect, test } from 'bun:test'
import { REPEATED_QUERY_MIN } from '@vittas/contracts'
import type { Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject, requestSpan, storeTraces } from '@vittas/testing'
import { detectIssues } from '../jobs/detect-issues'
import { testContext } from '../test-context'

/* Connections that stay open for minutes after they were answered. */

const MINUTE = 60_000
const NOW = Math.floor(Date.now() / MINUTE) * MINUTE

let db: Awaited<ReturnType<typeof createTestDatabases>>

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

type Connections = { answeredMs: number; openMs: number; steps?: (connection: Span) => Span[] }

const stepOf = (connection: Span, afterMs: number, step: Partial<Span>): Span => ({
  ...connection,
  spanId: crypto.randomUUID().replaceAll('-', '').slice(0, 16),
  parentSpanId: connection.spanId,
  kind: 'internal',
  startMs: connection.startMs + afterMs,
  attributes: {},
  ...step,
})

async function createChat() {
  const { project } = await createTestProject(db.postgres, 'Chat')
  await db.postgres.insert(schema.deployment).values({
    projectId: project.id,
    service: 'chat',
    environment: 'production',
    version: '2',
    source: 'reported',
    deployedAt: new Date(NOW - 60 * MINUTE),
  })
  const store = (serviceVersion: string, from: number, { answeredMs, openMs, steps }: Connections) =>
    storeTraces(
      db.clickhouse,
      project.id,
      Array.from({ length: 60 }, (_, i) => {
        const connection = requestSpan({
          service: 'chat',
          serviceVersion,
          // Real times are not whole milliseconds, and the database cuts them off
          startMs: NOW - (from - i * 0.8) * MINUTE + 0.9,
          durationMs: openMs,
          attributes: { 'http.response.status_code': '101', 'fw.answered_ms': String(answeredMs) },
        })
        return [connection, ...(steps?.(connection) ?? [])]
      }),
    )
  return {
    before: (connections: Connections) => store('1', 150, connections),
    after: (connections: Connections) => store('2', 57, connections),
    async detect() {
      await detectIssues.run(testContext(db))
      return db.postgres.query.issue.findMany({ where: { projectId: project.id } })
    },
  }
}

test('connections that stay open for longer after a deploy are no problem', async () => {
  const chat = await createChat()
  await chat.before({ answeredMs: 40, openMs: MINUTE })
  await chat.after({ answeredMs: 40, openMs: 5 * MINUTE })
  expect(await chat.detect()).toEqual([])
})

test('connections that are accepted later after a deploy blame the step that they waited for, not the time they were open', async () => {
  const chat = await createChat()
  const accepted = (answeredMs: number): Connections['steps'] => {
    const session = { name: 'SessionGuard', layer: 'guard', durationMs: answeredMs - 5.3 } as const
    return (connection) => [
      stepOf(connection, 5.3, session),
      stepOf(connection, answeredMs, { name: 'push', layer: 'handler', durationMs: MINUTE }),
    ]
  }
  await chat.before({ answeredMs: 50, openMs: 2 * MINUTE, steps: accepted(50) })
  await chat.after({ answeredMs: 250, openMs: 9 * MINUTE, steps: accepted(250) })
  const [issue, ...others] = await chat.detect()
  expect(others).toEqual([])
  expect(issue).toMatchObject({ kind: 'latency_regression' })
  expect(issue!.evidence).toContainEqual(
    expect.objectContaining({ type: 'span', label: 'SessionGuard', durationMs: 244.7 }),
  )
})

test('a query that repeats before the answer is an issue, but not one that a connection repeats while it is open', async () => {
  const repeat = (connection: Span, afterMs: number, pauseMs: number, sql: string) =>
    Array.from({ length: REPEATED_QUERY_MIN }, (_, i) =>
      stepOf(connection, afterMs + i * pauseMs, {
        name: 'SELECT',
        kind: 'client',
        layer: 'db',
        durationMs: 20,
        attributes: { 'db.query.text': sql },
      }),
    )
  const chat = await createChat()
  await chat.after({
    answeredMs: 150,
    openMs: 5 * MINUTE,
    steps: (connection) => [
      ...repeat(connection, 5, 25, 'SELECT * FROM member WHERE id = $1'),
      ...repeat(connection, 1_000, 1_000, 'SELECT * FROM message WHERE room_id = $1'),
    ],
  })
  const issues = await chat.detect()
  expect(issues).toMatchObject([{ kind: 'repeated_query' }])
  expect(JSON.stringify(issues[0]!.evidence)).toContain('FROM member')
})

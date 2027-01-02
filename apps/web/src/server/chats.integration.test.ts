import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import { AiSetting, type ChatSubject } from '@vittas/contracts'
import type { Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  logLine,
  requestSpan,
  storeErrorIssue,
  storeLogs,
  storeTrace,
} from '@vittas/testing'
import { eq } from 'drizzle-orm'
import type { App } from './app'
import { createTestApp, signUp } from './test-app'

const ADMIN = {
  name: 'Dev',
  email: 'dev@example.com',
  password: 'correct-horse-battery',
  organization: 'Backend',
}
const MINUTE = 60_000

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let cookie = ''
let organization = ''
let projectId = ''

const api = () => treaty(app, { headers: { cookie }, parseDate: false }).api
const chat = ({ kind, id }: ChatSubject, project = 'shop') =>
  api().projects({ project }).chats({ kind })({ id })
const connect = () =>
  db.settings
    .of(organization)
    .save(AiSetting, { provider: 'openai', model: 'gpt', apiKey: 'my-secret-key', baseUrl: null })
/** What the AI gets to read, which the page doesn't have before there is an answer */
const evidenceOf = async (subject: ChatSubject) => {
  await chat(subject).post({ question: 'How does it work?' })
  const asked = await db.postgres.query.chatQuestion.findFirst({ where: { status: 'pending' } })
  return asked!.evidence
}

beforeAll(async () => {
  db = await createTestDatabases()
  app = createTestApp(db)
  cookie = await signUp(app, ADMIN)
  organization = (await api().organizations.get()).data![0]!.id
  projectId = (await createTestProject(db.postgres, 'Shop')).project.id
  await createTestProject(db.postgres, 'Other')
})
beforeEach(async () => {
  await db.postgres.delete(schema.chatQuestion)
  await db.postgres.delete(schema.issue)
  await connect()
})
afterAll(() => db.drop())

/** A request in which a service runs the same query several times and then fails */
async function storeFailedOrder() {
  const startMs = Date.now() - MINUTE
  const traceId = crypto.randomUUID().replaceAll('-', '')
  const step = (overrides: Partial<Span>) =>
    requestSpan({ traceId, kind: 'internal', startMs: startMs + 1, native: '', attributes: {}, ...overrides })
  const query = (id: number) =>
    step({
      parentSpanId: 'service',
      name: 'SELECT products',
      kind: 'client',
      layer: 'db',
      startMs: startMs + 2 + id,
      durationMs: 1,
      attributes: {
        'db.query.text': `SELECT * FROM products WHERE id = ${id} AND owner = 'somchai@example.com'`,
      },
    })
  const { exceptions } = await storeTrace(db.clickhouse, projectId, [
    requestSpan({
      traceId,
      spanId: 'root',
      startMs,
      durationMs: 20,
      failed: true,
      attributes: { 'http.request.header.authorization': 'Bearer secret' },
    }),
    step({
      spanId: 'service',
      parentSpanId: 'root',
      name: 'OrdersService.create',
      layer: 'provider',
      durationMs: 15,
      failed: true,
      exceptions: [exceptionIn('OrdersService.create', 'Out of stock')],
    }),
    query(1),
    query(2),
    query(3),
  ])
  await storeLogs(db.clickhouse, projectId, [
    logLine({ traceId, timeMs: startMs + 5, message: 'Checking the stock' }),
  ])
  return { traceId, fingerprint: exceptions[0]!.fingerprint }
}

describe('a question about a request', () => {
  test('goes to the AI with its steps, its error and its log, and queries have no values of people', async () => {
    const { traceId } = await storeFailedOrder()
    const evidence = await evidenceOf({ kind: 'trace', id: traceId })
    expect(evidence).toMatchObject([
      { id: 'E1', type: 'request', trace: { id: traceId, status: 500, failed: true }, otherSteps: 0 },
      { id: 'E2', type: 'step', label: 'GET /orders', inside: null, status: 500 },
      { id: 'E3', type: 'step', label: 'OrdersService.create', inside: 'GET /orders', failed: true },
      {
        id: 'E4',
        type: 'step',
        label: 'SELECT * FROM products WHERE id = ? AND owner = ?',
        isQuery: true,
        inside: 'OrdersService.create',
        times: 3,
        durationMs: 3,
      },
      { id: 'E5', type: 'exception', exceptionType: 'TypeError', message: 'Out of stock' },
      { id: 'E6', type: 'occurrences', count: 1, requests: { total: 1, failed: 1 } },
      { id: 'E7', type: 'request_logs', total: 1, lines: [{ message: 'Checking the stock', afterMs: 5 }] },
    ])
    expect(JSON.stringify(evidence)).not.toMatch(/somchai|secret/)
  })

  test('of a request with very many steps keeps what failed and what took the most time', async () => {
    const traceId = crypto.randomUUID().replaceAll('-', '')
    const startMs = Date.now() - MINUTE
    const child = (index: number, overrides: Partial<Span> = {}) =>
      requestSpan({
        traceId,
        parentSpanId: 'root',
        name: `step ${index}`,
        kind: 'internal',
        layer: 'provider',
        startMs: startMs + index,
        durationMs: 1,
        ...overrides,
      })
    await storeTrace(db.clickhouse, projectId, [
      requestSpan({ traceId, spanId: 'root', startMs, durationMs: 200 }),
      ...Array.from({ length: 60 }, (_, index) =>
        child(index, index === 58 ? { failed: true } : index === 59 ? { durationMs: 90 } : {}),
      ),
    ])
    const evidence = await evidenceOf({ kind: 'trace', id: traceId })
    expect(evidence[0]).toMatchObject({ type: 'request', otherSteps: 21 })
    const labels = evidence.flatMap((item) => (item.type === 'step' ? item.label : []))
    expect(labels).toHaveLength(40)
    expect([labels[0], ...labels.slice(-2)]).toEqual(['GET /orders', 'step 58', 'step 59'])
  })

  test('that Vittas does not have says so', async () => {
    const { status } = await chat({ kind: 'trace', id: 'f'.repeat(32) }).post({ question: 'Why?' })
    expect(status).toBe(404)
  })
})

describe('a question about an issue', () => {
  const storeIssue = async () => {
    const { traceId, fingerprint } = await storeFailedOrder()
    const issue = await storeErrorIssue(db.postgres, {
      projectId,
      fingerprint,
      evidence: [
        {
          id: 'E1',
          type: 'exception',
          traceId,
          fingerprint,
          exceptionType: 'TypeError',
          message: 'Out of stock',
          thrownIn: 'OrdersService.create',
          count: null,
          stack: [],
        },
      ],
    })
    return { traceId, subject: { kind: 'issue' as const, id: issue.id } }
  }

  test('goes to the AI with its evidence and the steps of a request that had it', async () => {
    const { traceId, subject } = await storeIssue()
    const evidence = await evidenceOf(subject)
    expect(evidence.map(({ id, type }) => `${id} ${type}`)).toEqual([
      'E1 exception',
      'E2 occurrences',
      'E3 logs',
      'E4 request',
      'E5 step',
      'E6 step',
      'E7 step',
    ])
    expect(evidence[3]).toMatchObject({ trace: { id: traceId } })
  })

  test('can not be asked or read through another project', async () => {
    const { subject } = await storeIssue()
    await chat(subject).post({ question: 'Why?' })
    expect((await chat(subject, 'other').post({ question: 'Why?' })).status).toBe(404)
    expect((await chat(subject, 'other').get()).data?.questions).toEqual([])
    await chat(subject, 'other').delete()
    expect((await chat(subject).get()).data?.questions).toHaveLength(1)
  })
})

describe('the chat', () => {
  const ask = async (question: string) => {
    const { traceId } = await storeFailedOrder()
    const subject = { kind: 'trace' as const, id: traceId }
    return { subject, reply: await chat(subject).post({ question }) }
  }

  test('says who asked, and waits for the answer without showing what the AI reads', async () => {
    const { subject, reply } = await ask('  Why did it fail?  ')
    expect(reply.data).toMatchObject({
      ai: { provider: 'openai', model: 'gpt' },
      questions: [
        { text: 'Why did it fail?', askedBy: 'Dev', status: 'pending', answer: null, evidence: [] },
      ],
    })
    await db.postgres
      .update(schema.chatQuestion)
      .set({
        status: 'ready',
        answer: { statements: [{ basis: 'evidence', evidence: ['E1'], text: 'It failed' }] },
        evidence: [],
      })
      .where(eq(schema.chatQuestion.text, 'Why did it fail?'))
    await chat(subject).post({ question: 'And how do I fix it?' })
    expect((await chat(subject).get()).data?.questions).toMatchObject([
      { text: 'Why did it fail?', answer: { statements: [{ text: 'It failed' }] } },
      { text: 'And how do I fix it?', status: 'pending' },
    ])
  })

  test('asks again in place of a question that failed', async () => {
    const { subject } = await ask('Why?')
    await db.postgres.update(schema.chatQuestion).set({ status: 'failed', error: 'The AI is down' })
    expect((await chat(subject).get()).data?.questions).toMatchObject([{ error: 'The AI is down' }])
    await chat(subject).post({ question: 'Something else?' })
    await chat(subject).post({ question: 'Why?' })
    expect((await chat(subject).get()).data?.questions).toMatchObject([
      { text: 'Something else?' },
      { text: 'Why?', status: 'pending', error: null },
    ])
  })

  test('can be cleared without touching any other', async () => {
    const [first, second] = [await ask('One?'), await ask('Two?')]
    expect((await chat(first.subject).delete()).status).toBe(204)
    expect((await chat(first.subject).get()).data?.questions).toEqual([])
    expect((await chat(second.subject).get()).data?.questions).toHaveLength(1)
  })

  test('says who can connect an AI when there is none', async () => {
    await db.settings.of(organization).remove(AiSetting)
    const { subject, reply } = await ask('Why?')
    expect(reply.status).toBe(409)
    expect((await chat(subject).get()).data).toEqual({ ai: null, questions: [] })
  })

  test('takes a question of any kind but not an empty or a huge one', async () => {
    const statuses = await Promise.all(
      ['   ', 'x'.repeat(4_001)].map(async (question) => (await ask(question)).reply.status),
    )
    expect(statuses).toEqual([422, 422])
  })
})

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import { AiSetting, type Evidence, type SaveAiSettingInput } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  logLine,
  requestSpan,
  startAiServer,
  storeErrorIssue,
  storeLogs,
  storeTraces,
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
const QUERY: Evidence = {
  id: 'E1',
  type: 'repeated_query',
  traceId: 'a'.repeat(32),
  statement: 'SELECT * FROM products WHERE id = ?',
  count: 41,
  totalMs: 1230,
}
const cited = { evidence: ['E1'], text: 'One request repeats the same query' }
const CONTENT = { cause: 'code' as const, claims: [cited], summary: cited, nextSteps: [], unknowns: [] }

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let cookie = ''
let organization = ''
let projectId = ''
let issueId = ''

const api = () => treaty(app, { headers: { cookie }, parseDate: false }).api
const connection = () => api().organizations({ organization }).ai
const explanation = (project = 'shop', issue = issueId) =>
  api().projects({ project }).issues({ issue }).explanation
const detailOf = (error: { value: unknown } | null) => (error?.value as { detail?: string })?.detail

const ai = startAiServer(({ model }) =>
  model === 'gone' ? new Response(null, { status: 404 }) : { ready: true },
)
const COMPATIBLE: SaveAiSettingInput = {
  provider: 'compatible',
  model: 'llama',
  apiKey: 'my-secret-key',
  baseUrl: ai.baseUrl,
}

beforeAll(async () => {
  db = await createTestDatabases()
  app = createTestApp(db)
  cookie = await signUp(app, ADMIN)
  organization = (await api().organizations.get()).data![0]!.id
  const { project } = await createTestProject(db.postgres, 'Shop')
  projectId = project.id
  await createTestProject(db.postgres, 'Other')
  const [issue] = await db.postgres
    .insert(schema.issue)
    .values({
      projectId: project.id,
      kind: 'repeated_query',
      fingerprint: 'f1',
      title: 'GET /orders repeats a query',
      service: 'shop',
      environment: 'production',
      evidence: [QUERY],
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
    })
    .returning({ id: schema.issue.id })
  issueId = issue!.id
})
afterAll(async () => {
  await ai.stop()
  await db.drop()
})

describe('connecting AI', () => {
  test('without it issues still open, but asking for an explanation says who can connect it', async () => {
    expect((await connection().get()).data).toEqual({ connected: null })
    expect((await explanation().get()).data).toEqual({ ai: null, explanation: null, attempt: null })
    const { status, error } = await explanation().post()
    expect([status, detailOf(error)]).toEqual([409, expect.stringContaining('owner')])
  })

  test('values that do not work are not saved, and the answer says what to fix', async () => {
    const failed = await connection().put({ ...COMPATIBLE, model: 'gone' })
    expect([failed.status, detailOf(failed.error)]).toEqual([422, expect.stringContaining('model')])
    const noKey = await connection().put({ ...COMPATIBLE, provider: 'openai', apiKey: '' })
    expect([noKey.status, detailOf(noKey.error)]).toEqual([422, expect.stringContaining('API key')])
    const noAddress = await connection().put({ ...COMPATIBLE, baseUrl: 'localhost:11434' })
    expect(noAddress.status).toBe(422)
    expect((await connection().get()).data).toEqual({ connected: null })
  })

  test('the API key is never sent back, and the model can change without entering it again', async () => {
    const saved = await connection().put(COMPATIBLE)
    expect(saved.data).toEqual({
      provider: 'compatible',
      model: 'llama',
      baseUrl: ai.baseUrl,
      hasApiKey: true,
    })
    const changed = await connection().put({ ...COMPATIBLE, model: 'qwen', apiKey: '' })
    expect(JSON.stringify([changed.data, (await connection().get()).data])).not.toContain('my-secret-key')
    expect(await db.settings.of(organization).read(AiSetting)).toMatchObject({
      model: 'qwen',
      apiKey: 'my-secret-key',
    })
  })

  test('a saved key is not sent to a new address', async () => {
    const elsewhere = startAiServer(() => ({ ready: true }))
    const { baseUrl } = elsewhere
    expect((await connection().put({ ...COMPATIBLE, apiKey: '', baseUrl })).data).toMatchObject({
      hasApiKey: false,
    })
    await elsewhere.stop()
    await connection().put(COMPATIBLE)
  })

  test('another organization of the same person starts without a connection', async () => {
    const { data } = await api().organizations.post({ name: 'Side project' })
    const side = api().organizations({ organization: data!.id })
    expect((await side.ai.get()).data).toEqual({ connected: null })

    await side.ai.put({ ...COMPATIBLE, model: 'side' })
    expect((await connection().get()).data).toMatchObject({ connected: { model: 'llama' } })
    expect((await explanation().get()).data?.ai).toEqual({ provider: 'compatible', model: 'llama' })
    await side.ai.delete()
    expect((await connection().get()).data?.connected).not.toBeNull()
  })
})

describe('explaining an issue', () => {
  const finish = (outcome: Partial<typeof schema.issueExplanation.$inferInsert>) =>
    db.postgres
      .update(schema.issueExplanation)
      .set({ ...outcome, completedAt: new Date() })
      .where(eq(schema.issueExplanation.status, 'pending'))

  test('several people asking at once ask AI only once', async () => {
    const replies = await Promise.all([explanation().post(), explanation().post(), explanation().post()])
    for (const { data } of replies)
      expect(data).toMatchObject({ explanation: null, attempt: { status: 'pending', model: 'llama' } })
    expect(await db.postgres.$count(schema.issueExplanation)).toBe(1)
  })

  test('an explanation comes with the evidence AI saw, even after the issue has newer values', async () => {
    await finish({ status: 'ready', content: CONTENT })
    const change = (evidence: Evidence[]) =>
      db.postgres.update(schema.issue).set({ evidence }).where(eq(schema.issue.id, issueId))

    await change([{ ...QUERY, count: 50 }])
    expect((await explanation().get()).data).toMatchObject({
      explanation: { content: CONTENT, evidence: [{ count: 41 }], outdated: false },
      attempt: null,
    })
    await change([QUERY, { ...QUERY, id: 'E2', statement: 'SELECT 1' }])
    expect((await explanation().get()).data?.explanation?.outdated).toBe(true)
  })

  test('the previous explanation stays readable when a new one fails', async () => {
    await explanation().post()
    await finish({ status: 'failed', error: 'The provider is down' })
    expect((await explanation().get()).data).toMatchObject({
      explanation: { content: CONTENT },
      attempt: { status: 'failed', error: 'The provider is down' },
    })
  })

  test('of an error the AI gets how often it happens when someone asks, and the last logs before it', async () => {
    const MINUTE = 60_000
    const now = Date.now()
    const traces = await storeTraces(
      db.clickhouse,
      projectId,
      Array.from({ length: 10 }, (_, index) => [
        // The app handled the error in every second request
        requestSpan({
          startMs: now - (index + 1) * MINUTE,
          failed: index % 2 === 0,
          exceptions: [exceptionIn('pay')],
        }),
      ]),
    )
    const [latest] = traces
    const { fingerprint } = latest!.exceptions[0]!
    await storeLogs(db.clickhouse, projectId, [
      logLine({ timeMs: now - MINUTE, traceId: latest!.traceId, message: 'The bank said no' }),
    ])
    const error = await storeErrorIssue(db.postgres, {
      projectId,
      fingerprint,
      firstSeenAt: new Date(now - 300 * MINUTE),
      worsenedAt: new Date(now - 200 * MINUTE),
      evidence: [
        {
          id: 'E1',
          type: 'exception',
          traceId: latest!.traceId,
          fingerprint,
          exceptionType: 'TypeError',
          message: 'boom',
          thrownIn: 'pay',
          count: null,
          stack: [],
        },
      ],
    })
    await explanation('shop', error.id).post()
    const asked = await db.postgres.query.issueExplanation.findFirst({ where: { issueId: error.id } })
    expect(asked!.evidence).toMatchObject([
      { id: 'E1', type: 'exception' },
      {
        id: 'E2',
        type: 'occurrences',
        startedAt: now - 200 * MINUTE,
        hours: 24,
        count: 10,
        requests: { total: 10, failed: 5 },
      },
      { id: 'E3', type: 'logs', lines: [{ message: 'The bank said no' }] },
    ])
  })

  test('an issue can not be explained through another project', async () => {
    expect((await explanation('other').get()).status).toBe(404)
    expect((await explanation('other').post()).status).toBe(404)
  })
})

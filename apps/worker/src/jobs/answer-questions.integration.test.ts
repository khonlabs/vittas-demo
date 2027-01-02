import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { type AiEvidence, AiSetting } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject, startAiServer, storeErrorIssue } from '@vittas/testing'
import { testContext } from '../test-context'
import { answerQuestions } from './answer-questions'

const TRACE = 'a'.repeat(32)
const EVIDENCE: AiEvidence[] = [
  {
    id: 'E1',
    type: 'request',
    trace: {
      id: TRACE,
      routeId: 'r',
      method: 'GET',
      path: '/orders',
      service: 'shop',
      environment: 'production',
      version: '1.0.0',
      ts: Date.UTC(2027, 0, 1),
      duration: 40,
      openFor: null,
      status: 200,
      failed: false,
      layers: { handler: 40 },
      fingerprint: null,
      sampled: true,
    },
    usualMs: 20,
    otherSteps: 0,
  },
  {
    id: 'E2',
    type: 'repeated_query',
    traceId: TRACE,
    statement: 'SELECT * FROM products WHERE id = ?',
    count: 41,
    totalMs: 30,
  },
]
const SLOW = { basis: 'evidence', evidence: ['E2'], text: 'The same query ran 41 times.' }
const GENERAL = {
  basis: 'knowledge',
  evidence: [],
  text: 'One query for all of the rows is usually faster than one for each of them.',
}
const INVENTED = { basis: 'evidence', evidence: ['E2'], text: 'The table `invoices` has no index.' }

type Reply = Parameters<typeof startAiServer>[0]

let db: Awaited<ReturnType<typeof createTestDatabases>>
let project: Awaited<ReturnType<typeof createTestProject>>['project']
let server: ReturnType<typeof startAiServer> | undefined

const connect = async (reply: Reply) => {
  server = startAiServer(reply)
  await db.settings
    .of(project.organizationId)
    .save(AiSetting, { provider: 'compatible', model: 'llama', apiKey: null, baseUrl: server.baseUrl })
  return server
}
type Asked = Partial<typeof schema.chatQuestion.$inferInsert>
async function ask(text: string, asked: Asked = { traceId: TRACE }) {
  const [row] = await db.postgres
    .insert(schema.chatQuestion)
    .values({
      projectId: project.id,
      text,
      provider: 'compatible',
      model: 'llama',
      evidence: EVIDENCE,
      ...asked,
    })
    .returning()
  return () => db.postgres.query.chatQuestion.findFirst({ where: { id: row!.id } })
}
/** What the model read, as the last message of each request */
const readBy = ({ requests }: ReturnType<typeof startAiServer>) =>
  requests.map(({ messages }) => JSON.parse(messages.at(-1)!.content))

beforeAll(async () => {
  db = await createTestDatabases()
})
beforeEach(async () => {
  project = (await createTestProject(db.postgres, `Shop ${crypto.randomUUID().slice(0, 8)}`)).project
})
afterEach(async () => {
  await server?.stop()
  server = undefined
  await db.settings.of(project.organizationId).remove(AiSetting)
  await db.postgres.delete(schema.chatQuestion)
})
afterAll(() => db.drop())

const run = (signal?: AbortSignal) => answerQuestions.run(testContext(db, signal && { signal }))

test('a question gets its answer, with only the evidence that the answer cites', async () => {
  const asked = await connect(() => ({ statements: [SLOW, GENERAL] }))
  const question = await ask('Why is it slow?')
  await run()
  expect(await question()).toMatchObject({
    status: 'ready',
    answer: { statements: [SLOW, GENERAL] },
    evidence: [{ id: 'E2' }],
    inputTokens: 100,
    outputTokens: 50,
    completedAt: expect.any(Date),
  })
  expect(readBy(asked)).toMatchObject([{ about: 'GET /orders', question: 'Why is it slow?' }])
})

test('what the evidence does not support never reaches the page', async () => {
  await connect(() => ({ statements: [SLOW, INVENTED] }))
  const question = await ask('Why is it slow?')
  await run()
  expect(await question()).toMatchObject({ status: 'ready', answer: { statements: [SLOW] } })
})

test('a made up answer is asked for once more, and then the question fails', async () => {
  const { requests } = await connect(() => ({ statements: [INVENTED, GENERAL] }))
  const question = await ask('Why is it slow?')
  await run()
  await run()
  expect(await question()).toMatchObject({ status: 'failed', answer: null, evidence: [] })
  expect((await question())!.error).toBeTruthy()
  expect(requests).toHaveLength(2)
})

test('questions in one chat are answered in order, and each one knows the answers before it', async () => {
  const asked = await connect(() => Bun.sleep(20).then(() => ({ statements: [SLOW] })))
  await ask('Why is it slow?')
  await ask('How do I fix that?')
  await ask('Of another request', { traceId: 'b'.repeat(32) })
  await run()
  const read = readBy(asked)
  const of = (text: string) => read.find(({ question }) => question === text)
  expect(of('Why is it slow?').conversation).toEqual([])
  expect(of('How do I fix that?').conversation).toEqual([{ question: 'Why is it slow?', answer: SLOW.text }])
  expect(of('Of another request').conversation).toEqual([])
})

test('a question about an issue can be about its explanation', async () => {
  const cited = { evidence: ['E2'], text: 'The query repeats.' }
  const issue = await storeErrorIssue(db.postgres, { projectId: project.id, fingerprint: 'f' })
  await db.postgres.insert(schema.issueExplanation).values({
    issueId: issue.id,
    status: 'ready',
    provider: 'compatible',
    model: 'llama',
    evidence: [],
    content: { cause: 'code', summary: cited, claims: [], nextSteps: [], unknowns: [] },
    completedAt: new Date(Date.now() - 1_000),
  })
  const asked = await connect(() => ({ statements: [SLOW] }))
  await ask('How do I fix that?', { issueId: issue.id })
  await run()
  expect(readBy(asked)[0].conversation).toEqual([
    { question: 'Explain this issue', answer: 'The query repeats.' },
  ])
})

test('a question does not hang when the organization disconnected its AI', async () => {
  const question = await ask('Why is it slow?')
  await run()
  expect(await question()).toMatchObject({
    status: 'failed',
    error: expect.stringContaining('no longer connected'),
  })
})

test('a worker that stops while waiting for an answer leaves the question to the next one', async () => {
  const stopping = new AbortController()
  await connect(() => {
    stopping.abort()
    return Bun.sleep(60_000).then(() => ({ statements: [SLOW] }))
  })
  const question = await ask('Why is it slow?')
  await expect(run(stopping.signal)).rejects.toThrow(DOMException)
  expect(await question()).toMatchObject({ status: 'pending', completedAt: null })
})

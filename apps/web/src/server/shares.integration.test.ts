import { afterAll, beforeAll, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import type { Evidence, SharedContent, ShareInput } from '@vitthas/contracts'
import { schema } from '@vitthas/postgres'
import { createLogger } from '@vitthas/runtime'
import {
  createTestDatabases,
  exceptionIn,
  logLine,
  requestSpan,
  storeLogs,
  storeTrace,
  TEST_SECRET,
} from '@vitthas/testing'
import { eq } from 'drizzle-orm'
import { type App, createApp } from './app'
import { createAuth } from './auth'

/* An admin shares pages of a project, and a visitor without an account opens the links. */

const PASSWORD = 'correct-horse-battery'
const STATEMENT = 'SELECT * FROM orders WHERE id = $1'
/** Values that an app put in attributes, and names of machines and people. None of them may get out. */
const PRIVATE = ['somchai@example.com', 'shop-1', 'Tak']

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let projectId: string
let admin: ReturnType<typeof as>
let traceId: string
let fingerprint: string

const as = (cookie = '') => treaty(app, { headers: { cookie }, parseDate: false }).api
const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
const post = (path: string, body: object) =>
  app.fetch(
    new Request(`http://localhost/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

const shares = () => admin.projects({ project: 'shop' }).shares
const share = async (input: ShareInput) => (await shares().post(input)).data!
const open = (token: string) => as().shared({ token }).get()

/** What a visitor sees behind a new link. */
async function shared<K extends SharedContent['kind']>(input: ShareInput & { kind: K }) {
  const { data } = await open((await share(input)).token)
  return { page: data!, content: data!.content as Extract<SharedContent, { kind: K }> }
}

beforeAll(async () => {
  db = await createTestDatabases()
  app = createApp({
    ...db,
    auth: createAuth(db.postgres, { secret: TEST_SECRET }),
    log: createLogger('test'),
    ingestEndpoint: () => '',
  })
  const account = { name: 'Tak', email: 'tak@example.com', password: PASSWORD, organization: 'Backend' }
  admin = as(cookieOf(await post('/setup', account)))
  const organization = (await admin.organizations.get()).data![0]!.id
  await admin.organizations({ organization }).projects.post({ name: 'Shop' })
  const project = await db.postgres.query.project.findFirst({ where: { slug: 'shop' } })
  projectId = project!.id

  const request = requestSpan({
    failed: true,
    exceptions: [exceptionIn('findOrder')],
    attributes: { 'user.email': 'somchai@example.com' },
  })
  const query = requestSpan({
    traceId: request.traceId,
    parentSpanId: request.spanId,
    kind: 'client',
    layer: 'db',
    name: 'SELECT orders',
    startMs: request.startMs + 1,
    durationMs: 5,
    attributes: { 'db.query.text': STATEMENT, 'db.user': 'somchai@example.com' },
  })
  const stored = await storeTrace(db.clickhouse, projectId, [request, query])
  traceId = request.traceId
  fingerprint = stored.exceptions[0]!.fingerprint
  await storeLogs(db.clickhouse, projectId, [
    logLine({
      traceId,
      spanId: request.spanId,
      timeMs: request.startMs,
      message: 'Looking for the order',
      attributes: { email: 'somchai@example.com' },
    }),
  ])
})
afterAll(() => db.drop())

test('anyone with the link can read a request with its steps, queries and logs, but not the attributes', async () => {
  const { page, content } = await shared({ kind: 'trace', id: traceId })
  expect(page).toMatchObject({ title: 'GET /orders', project: 'Shop' })
  expect(content.detail.spans.map(({ name, attributes }) => [name, attributes])).toEqual([
    ['GET /orders', {}],
    ['SELECT orders', { 'db.query.text': STATEMENT }],
  ])
  expect(content.logs.items).toMatchObject([{ message: 'Looking for the order', attributes: {} }])
  for (const value of PRIVATE) expect(JSON.stringify(page)).not.toContain(value)
})

test('a shared error keeps its stack trace and the logs before it, without the machine or other requests', async () => {
  const { page, content } = await shared({ kind: 'error', id: fingerprint })
  expect(page.title).toBe('TypeError: boom')
  expect(content.detail.stack).toMatchObject([{ fn: 'findOrder', file: 'src/orders.ts' }])
  expect(content.detail.logsBefore).toMatchObject([{ message: 'Looking for the order' }])
  expect(content.detail.traces).toEqual([])
  for (const value of PRIVATE) expect(JSON.stringify(page)).not.toContain(value)
})

test('a shared issue names the deploy it blames, but not who made it, and stays as it was', async () => {
  const [deployment] = await db.postgres
    .insert(schema.deployment)
    .values({
      projectId,
      service: 'shop',
      environment: 'production',
      version: '1.0.0',
      source: 'reported',
      message: 'Load items one by one',
      author: 'Tak',
      deployedAt: new Date(),
    })
    .returning()
  const evidence: Evidence[] = [
    {
      id: 'E1',
      type: 'metric',
      metric: 'p95',
      label: 'p95',
      unit: 'ms',
      before: 100,
      after: 300,
      sampleSize: { before: 200, after: 180 },
    },
  ]
  const [issue] = await db.postgres
    .insert(schema.issue)
    .values({
      projectId,
      kind: 'latency_regression',
      fingerprint: 'slow',
      title: 'GET /orders got slower',
      service: 'shop',
      evidence,
      suspectDeploymentId: deployment!.id,
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
    })
    .returning()
  const link = await share({ kind: 'issue', id: issue!.id })
  await admin.projects({ project: 'shop' }).issues({ issue: issue!.id }).patch({ status: 'resolved' })

  const { data } = await open(link.token)
  expect(data).toMatchObject({
    title: 'GET /orders got slower',
    content: {
      kind: 'issue',
      issue: {
        status: 'open',
        evidence,
        suspectDeploy: { message: 'Load items one by one', author: null },
      },
    },
  })
})

test('a link stops working once it is deleted, has expired or was edited', async () => {
  const [deleted, expired] = [
    await share({ kind: 'trace', id: traceId }),
    await share({ kind: 'trace', id: traceId }),
  ]
  expect((await open(deleted.token)).status).toBe(200)
  expect((await shares()({ share: deleted.id }).delete()).status).toBe(204)
  await db.postgres
    .update(schema.shareLink)
    .set({ expiresAt: new Date(Date.now() - 1) })
    .where(eq(schema.shareLink.id, expired.id))
  for (const token of [deleted.token, expired.token, `${expired.token.slice(0, -4)}AAAA`, 'nope'])
    expect((await open(token)).status).toBe(410)
  const listed = (await shares().get()).data!.map(({ id }) => id)
  expect(listed).not.toContain(deleted.id)
  expect(listed).not.toContain(expired.id)
})

test('admins see every open link with who made it, and can copy the same link again', async () => {
  const link = await share({ kind: 'error', id: fingerprint })
  expect((await shares().get()).data?.[0]).toEqual({ ...link, title: 'TypeError: boom', createdBy: 'Tak' })
})

test('members can look at a project, but cannot make it public or see its links', async () => {
  const organization = (await admin.organizations.get()).data![0]!.id
  const { data: invitation } = await admin
    .organizations({ organization })
    .invitations.post({ email: 'mali@example.com', role: 'member' })
  const joined = await post(`/invitations/${invitation!.token}/accept`, { name: 'Mali', password: PASSWORD })
  const member = as(cookieOf(joined)).projects({ project: 'shop' })
  expect((await member.traces({ trace: traceId }).get()).status).toBe(200)
  expect((await member.shares.post({ kind: 'trace', id: traceId })).status).toBe(403)
  expect((await member.shares.get()).status).toBe(403)
  expect((await as().projects({ project: 'shop' }).shares.post({ kind: 'trace', id: traceId })).status).toBe(
    401,
  )
})

test('something that does not exist cannot be shared, and the link of an invitation opens no page', async () => {
  expect((await shares().post({ kind: 'trace', id: 'missing' })).status).toBe(404)
  expect((await shares().post({ kind: 'issue', id: crypto.randomUUID() })).status).toBe(404)
  const organization = (await admin.organizations.get()).data![0]!.id
  const { data: invitation } = await admin
    .organizations({ organization })
    .invitations.post({ email: 'nok@example.com', role: 'member' })
  expect((await open(invitation!.token)).status).toBe(410)
})

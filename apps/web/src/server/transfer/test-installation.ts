import { treaty } from '@elysia/eden'
import { AiSetting, BYTES_PER_GB, EmailSetting, type Evidence, type ImportStatus } from '@vittas/contracts'
import { createSettings, type Database, saveRetention, schema } from '@vittas/postgres'
import { createLogger, createSealer } from '@vittas/runtime'
import {
  createTestDatabases,
  exceptionIn,
  logLine,
  metricPoint,
  requestSpan,
  storeErrorIssue,
  storeLogs,
  storeMetrics,
  storeTraces,
} from '@vittas/testing'
import { sql } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { createApp } from '../app'
import { createAuth } from '../auth'
import type { Context } from '../context'
import { sampleNotice } from '../sample-message'
import { createSelfCheck } from '../self-check'
import { cookieOf, signUp } from '../test-app'
import { type Entry, openArchive, sealArchive } from './archive'

/* Whole installations for the tests of exports, and for the files that `bun run export:keep` keeps. */

export const DAY = 24 * 60 * 60_000
export const OWNER = { name: 'Tak', email: 'tak@example.com', password: 'correct-horse-battery' }
export const EMAIL = {
  provider: 'resend',
  apiKey: 're_secret',
  from: 'alerts@example.com',
} as const
export const RETENTION = { detailDays: 45, numberDays: 120, maxBytes: 20 * BYTES_PER_GB }

/** Each one has its own databases and its own secret, like on another machine. */
export async function createInstallation(options?: Parameters<typeof createTestDatabases>[0]) {
  const db = await createTestDatabases(options)
  const secret = crypto.randomUUID()
  const log = createLogger('test')
  const context: Context = {
    ...db,
    auth: createAuth(db.postgres, { secret }),
    settings: createSettings(db.postgres, await createSealer(secret)),
    log,
    selfCheck: createSelfCheck({ ...db, log }),
    allowSignUp: true,
    ingestEndpoint: () => '',
  }
  const app = createApp(context)
  const as = (cookie = '') => treaty(app, { headers: { cookie }, parseDate: false }).api
  const post = (path: string, body: object) =>
    app.fetch(
      new Request(`http://localhost/api${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  return {
    db,
    [Symbol.asyncDispose]: db.drop,
    context,
    app,
    /** The API as someone with this cookie sees it */
    as,
    /** Creates the first account and returns its cookie */
    setUp: (account = OWNER, organization = 'Backend') => signUp(app, { ...account, organization }),
    /** Returns a cookie, which is empty when the email or password is wrong */
    signIn: async ({ email, password }: { email: string; password: string }) =>
      cookieOf(await post('/auth/sign-in/email', { email, password })),
  }
}

/** A rule that told about an issue, which came back since then and waits for the next message */
async function tellAboutIssues(
  postgres: Database,
  { issueId, ...owner }: { organizationId: string; projectId: string; createdBy: string; issueId: string },
) {
  const notice = sampleNotice()
  const { name, condition } = notice.rule
  const [rule] = await postgres
    .insert(schema.alertRule)
    .values({ ...owner, name, condition })
    .returning()
  const ruleId = rule!.id
  const [told] = await postgres
    .insert(schema.alertNotice)
    .values({ ruleId, projectId: owner.projectId, event: notice.event, notice })
    .returning()
  await postgres.insert(schema.alertIssue).values([
    { ruleId, issueId, noticeId: told!.id },
    { ruleId, issueId },
  ])
}

export type Installation = Awaited<ReturnType<typeof createInstallation>>

/** An installation with at least one row in every table that an export has. `at` is when its apps were running. */
export async function createUsedInstallation(
  at: number,
  options?: Parameters<typeof createTestDatabases>[0],
) {
  const installation = await createInstallation(options)
  const { db, context } = installation
  const { postgres, clickhouse } = db

  const cookie = await installation.setUp()
  const owner = installation.as(cookie)
  const [organization] = (await owner.organizations.get()).data!
  await owner.organizations({ organization: organization!.id }).projects.post({ name: 'Shop' })
  const [project] = await postgres.select().from(schema.project)
  const [user] = await postgres.select().from(schema.user)
  const projectId = project!.id
  const createdBy = user!.id

  await context.settings.save(EmailSetting, EMAIL)
  await saveRetention(postgres, RETENTION)
  await context.settings
    .of(organization!.id)
    .save(AiSetting, { provider: 'openai', model: 'gpt', apiKey: 'sk-secret', baseUrl: null })
  await postgres.insert(schema.usageLimit).values({
    organizationId: organization!.id,
    limitBytes: 5_000_000_000,
    percents: [80, 100],
  })
  const [everyone] = await postgres.select().from(schema.destination)
  const [hook] = await postgres
    .insert(schema.destination)
    .values({
      organizationId: organization!.id,
      kind: 'webhook',
      name: 'On call',
      target: 'https://hooks.example.com/secret',
      createdBy,
    })
    .returning()
  await postgres
    .insert(schema.usageLimitDestination)
    .values({ organizationId: organization!.id, destinationId: everyone!.id })
  const usage = { month: '2026-01', limitBytes: 5_000_000_000, percent: 80 } as const
  const [usageNotice] = await postgres
    .insert(schema.usageNotice)
    .values({
      organizationId: organization!.id,
      ...usage,
      notice: {
        event: 'usage',
        test: false,
        organization: { id: organization!.id, name: 'Backend' },
        ...usage,
        usedBytes: 4_100_000_000,
        estimatedBytes: null,
      },
    })
    .returning()

  const [deployment] = await postgres
    .insert(schema.deployment)
    .values({
      projectId,
      service: 'shop',
      environment: 'production',
      version: '1.0.0',
      source: 'reported',
      commitSha: 'abc123',
      message: 'Read orders faster, "again"',
      author: 'Tak',
      filesChanged: ['src/orders.ts', 'src/a,b.ts'],
      deployedAt: new Date(at - DAY),
    })
    .returning()
  const evidence: Evidence[] = [
    {
      id: 'E1',
      type: 'repeated_query',
      traceId: 'a'.repeat(32),
      statement: "SELECT * FROM orders WHERE note = 'ชา\n\\'",
      count: 12,
      totalMs: 40.125,
    },
  ]
  const [issue] = await postgres
    .insert(schema.issue)
    .values({
      projectId,
      kind: 'repeated_query',
      fingerprint: 'orders',
      title: 'The same query 12 times',
      service: 'shop',
      environment: 'production',
      status: 'resolved',
      evidence,
      suspectDeploymentId: deployment!.id,
      firstSeenAt: new Date(at - DAY),
      lastSeenAt: new Date(at),
      resolvedAt: new Date(at),
      resolvedBy: createdBy,
    })
    .returning()
  const explanation = {
    issueId: issue!.id,
    provider: 'openai',
    model: 'gpt',
    evidence,
    requestedBy: createdBy,
  }
  await postgres.insert(schema.issueExplanation).values([
    {
      ...explanation,
      status: 'ready',
      content: {
        cause: 'code',
        summary: { text: 'It asks in a loop', evidence: ['E1'] },
        claims: [{ text: 'The query runs 12 times', evidence: ['E1'] }],
        nextSteps: [],
        unknowns: [],
      },
    },
    { ...explanation, status: 'pending' },
  ])
  const question = { projectId, provider: 'openai', model: 'gpt', evidence, askedBy: createdBy }
  await postgres.insert(schema.chatQuestion).values([
    {
      ...question,
      issueId: issue!.id,
      text: 'Why is it slow?',
      status: 'ready',
      answer: {
        statements: [{ basis: 'evidence', text: 'The query runs 12 times', evidence: ['E1'] }],
      },
    },
    { ...question, traceId: 'a'.repeat(32), text: 'And this one?', status: 'pending' },
  ])

  await storeErrorIssue(postgres, {
    projectId,
    fingerprint: 'zone-1',
    others: ['zone-2'],
    title: 'RangeError: Unknown time zone Mars/Olympus',
    firstSeenAt: new Date(at - DAY),
    lastSeenAt: new Date(at),
  })

  const condition = {
    metric: 'errorRate',
    environment: 'production',
    routeId: null,
    threshold: 5,
    windowMinutes: 15,
  } as const
  const [rule] = await postgres
    .insert(schema.alertRule)
    .values({
      organizationId: organization!.id,
      projectId,
      name: 'Too many errors',
      condition,
      watchingSince: new Date(at - DAY),
      createdBy,
    })
    .returning()
  await postgres.insert(schema.alertRuleDestination).values({ ruleId: rule!.id, destinationId: hook!.id })
  const [check] = await postgres
    .insert(schema.uptimeCheck)
    .values({
      projectId,
      url: 'https://shop.example.com/health',
      intervalMinutes: 5,
      nextCheckAt: new Date(at),
      downSince: new Date(at),
      createdBy,
    })
    .returning()
  await postgres.insert(schema.uptimeResult).values([
    { checkId: check!.id, checkedAt: new Date(at - 300_000), up: true, statusCode: 200, durationMs: 1 / 3 },
    { checkId: check!.id, checkedAt: new Date(at), up: false, error: 'No answer within 10 seconds' },
  ])
  const [incident] = await postgres
    .insert(schema.alertIncident)
    .values([
      { ruleId: rule!.id, projectId, startedAt: new Date(at), peakValue: 50 },
      { ruleId: rule!.id, projectId, checkId: check!.id, startedAt: new Date(at), peakValue: 1 },
    ])
    .returning()
  const [alertNotice] = await postgres
    .insert(schema.alertNotice)
    .values({
      ruleId: rule!.id,
      projectId,
      incidentId: incident!.id,
      event: 'firing',
      notice: {
        event: 'firing',
        test: false,
        project: { slug: 'shop', name: 'Shop' },
        rule: { name: 'Too many errors', route: null, condition },
        incident: { start: at, end: null, peak: 50 },
        deploys: [],
        errors: [],
      },
    })
    .returning()
  await postgres.insert(schema.delivery).values([
    { alertNoticeId: alertNotice!.id, destinationId: hook!.id },
    { usageNoticeId: usageNotice!.id, destinationId: everyone!.id, userId: createdBy },
  ])

  await tellAboutIssues(postgres, {
    organizationId: organization!.id,
    projectId,
    createdBy,
    issueId: issue!.id,
  })

  const failed = requestSpan({
    startMs: at - 1000.123,
    failed: true,
    exceptions: [exceptionIn('findOrder', 'No order "7"\nin the shop 🛒')],
  })
  const query = requestSpan({
    traceId: failed.traceId,
    parentSpanId: failed.spanId,
    startMs: at - 999.5,
    durationMs: 1 / 3,
    kind: 'client',
    layer: 'db',
    attributes: { 'db.query.text': "SELECT 'ชา'" },
  })
  await storeTraces(clickhouse, projectId, [[failed, query], [requestSpan({ startMs: at - 3 * DAY })]])
  await storeLogs(clickhouse, projectId, [
    logLine({ timeMs: at - 900.25, traceId: failed.traceId, spanId: failed.spanId }),
    // The same line twice is two lines
    logLine({ timeMs: at - 800 }),
    logLine({ timeMs: at - 800 }),
  ])
  await storeMetrics(clickhouse, projectId, [
    metricPoint({ timeMs: at, value: 1 / 3 }),
    metricPoint({
      metric: 'http.server.request.duration',
      kind: 'histogram',
      cumulative: true,
      startMs: at - DAY,
      timeMs: at,
      count: 3,
      sum: 0.7,
      buckets: new Map([
        [0.5, 2],
        [Number.POSITIVE_INFINITY, 1],
      ]),
    }),
  ])
  return { ...installation, cookie, projectId, organizationId: organization!.id, traceId: failed.traceId }
}

export type Client = ReturnType<Installation['as']>

export const PASSWORD = 'a password for the file'

/** The whole installation, or one organization or project of it as `client.organizations({ … })` and `client.projects({ … })` give it */
type Exported = { exports: Pick<Client['exports'], 'post'> }
/** This installation, or one organization of it */
type Importing = { imports: Pick<Client['imports'], 'post'> }

export async function download(
  client: Client,
  { telemetry = true, of = client }: { telemetry?: boolean; of?: Exported } = {},
) {
  const { data } = await of.exports.post({ password: PASSWORD, telemetry })
  const file = await client.exports({ export: data!.id }).file.get()
  const name = decodeURIComponent(new Headers(file.headers).get('content-disposition')!.split("''")[1]!)
  // Eden reads the body, whatever its type says
  return { id: data!.id, name, file: new Uint8Array(file.data as unknown as ArrayBuffer) }
}

export const entriesIn = async (file: Uint8Array) =>
  Array.fromAsync(await openArchive(PASSWORD, new Blob([file.slice()]).stream()))

/** A file that has exactly these entries */
export async function seal(entries: Entry[]) {
  const file = await sealArchive(
    PASSWORD,
    (async function* () {
      yield* entries
    })(),
  )
  return new Response(file).bytes()
}

const asFile = (bytes: Uint8Array) => new File([bytes.slice()], 'part')

/** Reads what is in the file, as the page does before it asks */
export const open = (into: Importing, file: Uint8Array, password = PASSWORD) =>
  into.imports.post({ password, start: asFile(file.subarray(0, 1024 * 1024)) })

/** Sends the file in small parts, as the page does with a large one */
export async function upload(
  client: Client,
  file: Uint8Array,
  { into = client }: { into?: Importing } = {},
): Promise<ImportStatus> {
  const { data, error } = await open(into, file)
  if (error) throw new Error(JSON.stringify(error.value))
  const running = client.imports({ import: data.id })
  const size = Math.ceil(file.length / 3)
  for (let part = 0; part * size < file.length; part++)
    await running.parts({ part }).put({ bytes: asFile(file.subarray(part * size, (part + 1) * size)) })
  await running.finish.post()
  while (true) {
    const { data: status } = await running.get()
    if (status!.state === 'done' || status!.state === 'failed') return status!
    await Bun.sleep(50)
  }
}

export const postgresRows = async ({ db }: Installation, table: PgTable) => {
  const rows: { row: string }[] = await db.postgres.execute(
    sql`select row_to_json(t)::text as row from ${table} t order by 1`,
  )
  return rows.map(({ row }) => JSON.parse(row))
}

/** Counters that are added up later are read as their total */
export const telemetryRows = async ({ db }: Installation, table: string) => {
  const isAddedUp = ['request_stats_1m', 'error_groups', 'service_versions', 'usage_1d'].includes(table)
  const rows = await db.clickhouse.client.query({
    query: `SELECT * FROM ${table} ${isAddedUp ? 'FINAL' : ''} ORDER BY ALL`,
    format: 'JSONEachRow',
  })
  return rows.json()
}

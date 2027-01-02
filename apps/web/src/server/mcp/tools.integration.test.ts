import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server'
import type { ClickHouse } from '@vittas/clickhouse'
import type { AlertNotice, Deploy, Evidence } from '@vittas/contracts'
import { createSettings, schema } from '@vittas/postgres'
import { createLogger, createSealer } from '@vittas/runtime'
import {
  createTestDatabases,
  createTestProject,
  logLine,
  metricPoint,
  requestSpan,
  storeErrorIssue,
  storeLogs,
  storeMetrics,
  storeTrace,
  storeTraces,
  TEST_SECRET,
} from '@vittas/testing'
import { createSelfCheck } from '../self-check'
import { withTooMuchToRead } from '../test-app'
import { MAX_ANSWER } from './answer'
import { registerTools } from './tools'

/* A project where a lot is wrong at once, with the stack traces, queries and logs that real frameworks write. */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOW = Date.now()
const ERRORS = 50
const SECRET = 'do-not-tell'

type Input = Record<string, unknown>

let db: Awaited<ReturnType<typeof createTestDatabases>>
let client: Client
let projectId: string

const framesOf = (from: number, count: number) =>
  Array.from(
    { length: count },
    (_, i) =>
      `    at async RouterLayer.handleRequest (/srv/app/node_modules/framework/dist/router/layers/request-layer.js:${from + i}:21)`,
  )

/** What frameworks leave in a stack trace, with one line of the app in it */
const stackOf = (fn: string, message: string) =>
  [
    `QueryFailedError: ${message}`,
    ...framesOf(100, 10),
    `    at async ${fn} (/srv/app/src/orders/orders.repository.ts:42:11)`,
    ...framesOf(200, 50),
  ].join('\n')

const LETTERS = 'abcdefghijklmnopqrstuvwxyz'
/** Without digits, because errors that only differ in a number are the same one */
const wordFor = (index: number) => `${LETTERS[Math.floor(index / 26)]}${LETTERS[index % 26]}`

const exceptionFor = (index: number) => {
  const message = `Could not read the ${wordFor(index)} orders, because the database closed the connection`
  return {
    type: 'QueryFailedError',
    message,
    stacktrace: stackOf(`load${wordFor(index)}Orders`, message),
    process: { host: 'shop-1', runtime: 'node 22.15.0', uptimeMs: HOUR },
  }
}

const LONG_QUERY = `SELECT ${Array.from({ length: 200 }, (_, i) => `orders.column_${i}`).join(', ')} FROM orders`

async function storeDeploy(version: string, minutesAgo: number): Promise<Deploy> {
  const [row] = await db.postgres
    .insert(schema.deployment)
    .values({
      projectId,
      service: 'shop',
      environment: 'production',
      version,
      source: 'reported',
      message: 'Read orders in a new way',
      filesChanged: Array.from(
        { length: 400 },
        (_, i) => `src/orders/generated/some-long-folder/file-${i}.ts`,
      ),
      deployedAt: new Date(NOW - minutesAgo * MINUTE),
    })
    .returning()
  const { id, service, environment, source, message, filesChanged, deployedAt } = row!
  const ts = deployedAt.getTime()
  const rest = { previousVersion: null, commit: null, author: null }
  return { id, service, environment, version, source, message, filesChanged, ts, ...rest }
}

/** One route that the deploy made slower, with enough requests on both sides to say so */
async function storeTraffic(deploy: Deploy) {
  const traffic = (serviceVersion: string, durationMs: number, from: number) =>
    storeTraces(
      db.clickhouse,
      projectId,
      Array.from({ length: 60 }, (_, i) => [
        requestSpan({
          serviceVersion,
          durationMs,
          startMs: deploy.ts + from + i * 30_000,
          name: 'GET /products',
          attributes: { 'http.route': '/products' },
        }),
      ]),
    )
  await traffic('1', 50, -HOUR)
  const [slow] = await traffic(deploy.version, 400, 3 * MINUTE)
  const routeId = slow!.requests[0]!.route.id
  await db.postgres.insert(schema.issue).values({
    projectId,
    kind: 'latency_regression',
    fingerprint: 'slower',
    title: 'GET /products slowed from 50 ms to 400 ms',
    service: 'shop',
    environment: 'production',
    routeId,
    evidence: [
      {
        id: 'E1',
        type: 'span',
        traceId: slow!.traceId,
        spanId: slow!.spans[0]!.spanId,
        label: 'GET /products',
        durationMs: 400,
      },
    ],
    suspectDeploymentId: deploy.id,
    firstSeenAt: new Date(deploy.ts + 5 * MINUTE),
    lastSeenAt: new Date(),
  })
  return routeId
}

/** Errors with an issue each. The first one is in staging too and has an explanation. */
async function storeErrors(deploy: Deploy) {
  const failures = (environment: string, count: number) =>
    storeTraces(
      db.clickhouse,
      projectId,
      Array.from({ length: count }, (_, index) => {
        const exceptions = [exceptionFor(index)]
        const request = requestSpan({
          environment,
          serviceVersion: '2',
          failed: true,
          exceptions,
          startMs: NOW - 10 * MINUTE - index * 1_000,
        })
        const step = {
          traceId: request.traceId,
          environment,
          serviceVersion: '2',
          startMs: request.startMs + 1,
        }
        return [
          request,
          ...Array.from({ length: 30 }, () =>
            requestSpan({
              ...step,
              parentSpanId: request.spanId,
              kind: 'client',
              layer: 'db',
              name: 'SELECT',
              failed: true,
              exceptions,
              attributes: { 'db.query.text': LONG_QUERY },
            }),
          ),
        ]
      }),
    )
  const errors = [...(await failures('production', ERRORS)), ...(await failures('staging', 1))]
  return Promise.all(
    errors.map(async ({ traceId, exceptions: [exception], requests: [request] }) => {
      const { fingerprint, type, message, stack } = exception!
      const evidence: Evidence[] = [
        {
          id: 'E1',
          type: 'exception',
          traceId,
          fingerprint,
          exceptionType: type,
          message,
          thrownIn: 'GET /orders',
          count: null,
          stack: stack.slice(-1),
        },
        { id: 'E2', type: 'deployment', deploy },
      ]
      const issue = await storeErrorIssue(db.postgres, {
        projectId,
        fingerprint,
        title: `${type}: ${message}`,
        environment: request!.entry.environment,
        routeId: request!.route.id,
        suspectDeploymentId: deploy.id,
        evidence,
      })
      return { issue, traceId, fingerprint, message, evidence }
    }),
  )
}
type StoredError = Awaited<ReturnType<typeof storeErrors>>[number]

async function storeExplanation({ issue, evidence }: StoredError) {
  await db.postgres.insert(schema.issueExplanation).values({
    issueId: issue.id,
    status: 'ready',
    provider: 'openai',
    model: 'test',
    evidence: [
      ...evidence,
      { id: 'E3', type: 'logs', lines: [{ level: 'warn', message: 'Connection closed', beforeMs: 20 }] },
    ],
    content: {
      cause: 'dependency',
      summary: { text: 'The database closed the connection.', evidence: ['E1', 'E3'] },
      claims: [{ text: 'The app said so right before.', evidence: ['E3'] }],
      nextSteps: [],
      unknowns: [],
    },
  })
}

/** The app logs each error with its whole stack trace, and the same line for as long as it connects at startup, which is no request */
async function storeLog(errors: StoredError[]) {
  const connecting = requestSpan({ kind: 'client', layer: 'db', name: 'connect' })
  await storeTrace(db.clickhouse, projectId, [connecting])
  await storeLogs(db.clickhouse, projectId, [
    ...errors.map(({ traceId, message }, index) =>
      logLine({
        level: 'error',
        message: `Request failed: ${message}`,
        traceId,
        timeMs: NOW - 10 * MINUTE,
        attributes: {
          'exception.type': 'QueryFailedError',
          'exception.message': message,
          'exception.stacktrace': exceptionFor(index).stacktrace,
          query: LONG_QUERY,
        },
      }),
    ),
    ...Array.from({ length: 20 }, (_, i) =>
      logLine({ message: 'Still connecting', traceId: connecting.traceId, timeMs: NOW - MINUTE - i }),
    ),
  ])
}

async function storeAlert(deploy: Deploy, routeId: string, errors: StoredError[]) {
  const { organizationId } = (await db.postgres.query.project.findFirst({ where: { id: projectId } }))!
  const rule = {
    name: 'Failures in production',
    condition: {
      metric: 'errorRate' as const,
      environment: 'production',
      routeId: null,
      threshold: 5,
      windowMinutes: 15 as const,
    },
  }
  const [{ id: ruleId } = { id: '' }] = await db.postgres
    .insert(schema.alertRule)
    .values({ ...rule, organizationId, projectId })
    .returning()
  const startedAt = new Date(NOW - 9 * MINUTE)
  const [incident] = await db.postgres
    .insert(schema.alertIncident)
    .values({ ruleId, projectId, startedAt, peakValue: 40 })
    .returning()
  const notice: AlertNotice = {
    event: 'firing',
    test: false,
    project: { slug: 'shop', name: 'Shop' },
    rule: { ...rule, route: null },
    incident: { start: startedAt.getTime(), end: null, peak: 40 },
    deploys: [deploy],
    errors: errors.map(({ fingerprint, message }, index) => ({
      fingerprint,
      title: `QueryFailedError: ${message}`,
      type: 'QueryFailedError',
      message,
      service: 'shop',
      version: '2',
      environment: 'production',
      route: 'GET /orders',
      count: ERRORS - index,
      stack: [{ fn: 'loadOrders', file: 'src/orders.ts', line: 1, inApp: true }],
      suspectDeploy: deploy,
    })),
    traffic: {
      series: [],
      requests: 100,
      affected: 40,
      routes: [
        { id: routeId, name: 'GET /products', service: 'shop', requests: 60, affected: 40, value: 66 },
      ],
    },
  }
  await db.postgres
    .insert(schema.alertNotice)
    .values({ ruleId, projectId, incidentId: incident!.id, event: 'firing', notice })
}

async function storeUptime() {
  const downSince = new Date(NOW - 2 * MINUTE)
  const url = `https://shop.example.com/health?key=${SECRET}`
  const [check] = await db.postgres
    .insert(schema.uptimeCheck)
    .values({ projectId, url, intervalMinutes: 1, downSince })
    .returning()
  await db.postgres.insert(schema.uptimeResult).values(
    Array.from({ length: 10 }, (_, i) => ({
      checkId: check!.id,
      checkedAt: new Date(NOW - i * MINUTE),
      up: i > 2,
      statusCode: i > 2 ? 200 : 503,
      durationMs: 20,
    })),
  )
}

/** An assistant that may read everything here */
async function connectAssistant(clickhouse: ClickHouse) {
  const member = await db.postgres.query.organizationMember.findFirst()
  const server = new McpServer({ name: 'vittas', version: '1' })
  const log = createLogger('test')
  const context = {
    ...db,
    clickhouse,
    settings: createSettings(db.postgres, await createSealer(TEST_SECRET)),
    log,
    selfCheck: createSelfCheck({ ...db, log }),
    mcpUrl: 'https://vittas.example.com/mcp',
  }
  registerTools(server, context, { userId: member!.userId, organizations: [member!.organizationId] })
  const [here, there] = InMemoryTransport.createLinkedPair()
  const assistant = new Client({ name: 'test', version: '1' })
  await Promise.all([server.connect(there), assistant.connect(here)])
  return assistant
}

const call = async (name: string, args: Input = {}, assistant = client) => {
  const input = name === 'list_projects' ? args : { project: 'shop', ...args }
  const { content, isError } = await assistant.callTool({ name, arguments: input })
  const [part] = content
  if (part?.type !== 'text') throw new Error('The tool answered without text')
  expect(part.text.length).toBeLessThanOrEqual(MAX_ANSWER)
  return { isError: !!isError, answer: isError ? part.text : JSON.parse(part.text) }
}
const read = async (name: string, args?: Input) => (await call(name, args)).answer

beforeAll(async () => {
  db = await createTestDatabases()
  const { project } = await createTestProject(db.postgres, 'Shop')
  projectId = project.id
  await storeDeploy('1', 180)
  const deploy = await storeDeploy('2', 90)
  const routeId = await storeTraffic(deploy)
  const errors = await storeErrors(deploy)
  await storeExplanation(errors[0]!)
  await storeLog(errors.slice(0, ERRORS))
  const [{ traceId }] = errors as [StoredError]
  const counted = { timeMs: NOW - 10 * MINUTE, value: 1, traceId, spanId: 'b'.repeat(16) }
  await storeMetrics(db.clickhouse, projectId, [
    metricPoint({ value: 200_000_000 }),
    metricPoint({ metric: 'orders', unit: '', kind: 'counter', value: 1, exemplars: [counted] }),
  ])
  await storeAlert(deploy, routeId, errors.slice(0, ERRORS))
  await storeUptime()

  client = await connectAssistant(db.clickhouse)
}, 60_000)
afterAll(() => db.drop())

type Opener = { tool: string; argument: string }
const ISSUE = { tool: 'get_issue', argument: 'issue' }
const TRACE = { tool: 'get_trace', argument: 'trace' }
const ROUTE = { tool: 'get_route', argument: 'route' }
const DEPLOY = { tool: 'get_deploy', argument: 'deploy' }

/** The fields that a description of a tool names */
const OPENED_BY: Record<string, Opener> = { issue: ISSUE, traceId: TRACE, routeId: ROUTE }
/** What an `id` is of, by the field around it */
const ID_IN: Record<string, Opener> = {
  issues: ISSUE,
  get_issue: ISSUE,
  request: TRACE,
  requests: TRACE,
  items: TRACE,
  slowest: TRACE,
  failed: TRACE,
  route: ROUTE,
  routes: ROUTE,
  deploy: DEPLOY,
  deploys: DEPLOY,
  suspectDeploy: DEPLOY,
  deployBefore: DEPLOY,
}
/** Cited by an explanation, or a name to filter by */
const NO_ID_IN = ['evidence', 'citedEvidence', 'services']

/** Every id in an answer with the tool that opens it. Fails on one that no description explains. */
function idsIn(value: unknown, around: string): { opener: Opener; id: string }[] {
  if (Array.isArray(value)) return value.flatMap((item) => idsIn(item, around))
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, field]) => {
    if (key === 'attributes' || (key === 'id' && NO_ID_IN.includes(around))) return []
    if (typeof field !== 'string') return idsIn(field, key)
    const opener = key === 'id' ? ID_IN[around] : OPENED_BY[key]
    if (opener) return [{ opener, id: field }]
    if (/^id$|Id$|fingerprint/i.test(key)) throw new Error(`Nothing opens ${key} in ${around}`)
    return []
  })
}

const EVERY_TOOL: Record<string, () => Promise<Input>> = {
  list_projects: async () => ({}),
  get_overview: async () => ({}),
  list_issues: async () => ({}),
  get_issue: async () => ({
    issue: (await read('list_issues', { kind: 'latency_regression' })).issues[0].id,
  }),
  list_routes: async () => ({}),
  get_route: async () => ({ route: (await read('list_routes')).routes[0].id }),
  search_requests: async () => ({}),
  get_trace: async () => ({ trace: (await read('search_requests', { status: 'error' })).items[0].id }),
  search_logs: async () => ({}),
  list_metrics: async () => ({}),
  get_metric: async () => ({ metric: 'orders' }),
  list_deploys: async () => ({}),
  get_deploy: async () => ({ deploy: (await read('list_deploys')).deploys[0].id }),
  list_alerts: async () => ({}),
  list_uptime: async () => ({}),
}

test('every id in any answer opens with the tool that its description names, and no answer is too long', async () => {
  const { tools } = await client.listTools()
  expect(tools.map(({ name }) => name).toSorted()).toEqual(Object.keys(EVERY_TOOL).toSorted())

  const opened = new Set<string>()
  const follow = async (tool: string, args: Input): Promise<void> => {
    const { isError, answer } = await call(tool, args)
    expect({ tool, args, isError }).toEqual({ tool, args, isError: false })
    for (const { opener, id } of idsIn(answer, tool)) {
      const key = `${opener.tool} ${id}`
      if (opened.has(key)) continue
      opened.add(key)
      await follow(opener.tool, { [opener.argument]: id })
    }
  }
  for (const [tool, argumentsOf] of Object.entries(EVERY_TOOL)) await follow(tool, await argumentsOf())

  const kinds = new Set([...opened].map((key) => key.split(' ')[0]))
  expect([...kinds].toSorted()).toEqual(['get_deploy', 'get_issue', 'get_route', 'get_trace'])
  expect([...opened].filter((key) => key.startsWith('get_issue'))).toHaveLength(ERRORS + 2)
}, 120_000)

test('the overview says what is wrong right now, and has the routes that a deploy left worse', async () => {
  const { situation, regressions } = await read('get_overview')
  expect(situation).toMatchObject({
    kind: 'down',
    addresses: [{ url: expect.not.stringContaining('?') }],
  })
  expect(regressions).toMatchObject([
    {
      deploy: { version: '2', service: 'shop' },
      path: '/products',
      verdict: 'slower',
      before: { p95: 50 },
      after: { p95: 400 },
      traceId: expect.any(String),
    },
  ])
})

test('a list of issues says where, how often and how bad each one is', async () => {
  const { issues } = await read('list_issues', { environment: 'staging' })
  expect(issues).toMatchObject([
    {
      kind: 'error',
      route: 'GET /orders',
      routeId: expect.any(String),
      impact: 'failed',
      lastDay: { count: 1, failedRequests: 1 },
      suspectDeploy: { version: '2' },
    },
  ])
})

test('a page with fewer rows is followed by the next one without a gap', async () => {
  const { issues: all } = await read('list_issues', { kind: 'error', environment: 'production' })
  const page = (page?: string) =>
    read('list_issues', { kind: 'error', environment: 'production', limit: 10, page })
  const idsOf = (rows: { id: string }[]) => rows.map(({ id }) => id)
  const first = await page()
  const second = await page(first.next)
  expect(idsOf([...first.issues, ...second.issues])).toEqual(idsOf(all.slice(0, 20)))
})

test('an assistant that goes on with `next` reads every request and every log line once', async () => {
  const everyPage = async (tool: string, rowsOf: (answer: Awaited<ReturnType<typeof read>>) => string[]) => {
    const rows: string[] = []
    let answer = await read(tool, { limit: 7 })
    for (;;) {
      rows.push(...rowsOf(answer))
      if (!answer.next) return { rows, total: answer.total }
      answer = await read(tool, { limit: 7, page: answer.next })
    }
  }
  const requests = await everyPage('search_requests', ({ items }) =>
    items.map(({ id }: { id: string }) => id),
  )
  expect(new Set(requests.rows).size).toBe(requests.total)
  expect(requests.rows).toHaveLength(requests.total)
  const logs = await everyPage('search_logs', ({ lines }) =>
    lines.flatMap(({ times = 1, message }: { times?: number; message: string }) =>
      Array(times).fill(message),
    ),
  )
  expect(logs.rows).toHaveLength(logs.total)
})

test('an issue has the same error in the other environment and the evidence that its explanation cites', async () => {
  const { issues } = await read('list_issues', { environment: 'staging' })
  const [{ issue }] = (await read('get_issue', { issue: issues[0].id })).error.elsewhere
  const { environment, explanation, error } = await read('get_issue', { issue })
  expect(environment).toBe('production')
  expect(explanation.citedEvidence).toMatchObject([{ id: 'E1' }, { id: 'E3', lines: [{ beforeMs: 20 }] }])
  expect(error.elsewhere).toMatchObject([{ environment: 'staging', issue: issues[0].id }])
})

test('logs have the error of their request instead of a stack trace, and a repeated line once', async () => {
  const { lines } = await read('search_logs')
  expect(lines[0]).toMatchObject({ message: 'Still connecting', times: 20 })
  // No tool opens a trace without a request
  expect(lines[0]).not.toHaveProperty('traceId')
  expect(lines[1]).toMatchObject({
    traceId: expect.any(String),
    requestError: { type: 'QueryFailedError', issue: expect.any(String) },
    error: {
      type: 'QueryFailedError',
      at: expect.stringMatching(/^load\w+Orders \(src\/orders\/orders\.repository\.ts:42\)$/),
    },
  })
  expect(JSON.stringify(lines)).not.toContain('node_modules')
  expect(lines).toHaveLength(31)
})

test('alerts say what went off, why, and that it still goes on', async () => {
  const { alerts, url } = await read('list_alerts')
  expect(alerts).toHaveLength(1)
  expect(alerts[0]).toMatchObject({
    rule: 'Failures in production',
    startedAt: expect.stringMatching(/Z$/),
    peak: 40,
    condition: { metric: 'errorRate', threshold: 5 },
    deploys: [{ version: '2' }],
    routes: [{ name: 'GET /products', affected: 40 }],
  })
  expect(alerts[0].errors[0]).toMatchObject({ issue: expect.any(String), count: ERRORS })
  expect(alerts[0]).not.toHaveProperty('endedAt')
  expect(url).toBe('https://vittas.example.com/alerts?project=shop')
  expect((await read('list_alerts', { range: '2026-01-01T00:00Z/2026-01-02T00:00Z' })).alerts).toEqual([])
})

test('uptime says what is down since when, without what people put in the address to get in', async () => {
  const { addresses } = await read('list_uptime')
  expect(addresses).toMatchObject([
    {
      url: 'https://shop.example.com/health',
      status: 'down',
      downSince: expect.stringMatching(/Z$/),
      latest: { up: false, statusCode: 503 },
      uptime: 0.7,
    },
  ])
  const failed = addresses[0].failures.reduce((sum: number, slot: { failed: number }) => sum + slot.failed, 0)
  expect(failed).toBe(3)
  expect(JSON.stringify(addresses)).not.toContain(SECRET)
})

test('an assistant that asks about more data than ClickHouse can read in time hears to ask about less', async () => {
  const assistant = await connectAssistant(await withTooMuchToRead(db))
  const { isError, answer } = await call('get_overview', {}, assistant)
  expect(isError).toBe(true)
  expect(answer).toContain('Choose a shorter period')
})

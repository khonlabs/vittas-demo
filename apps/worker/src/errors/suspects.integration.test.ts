import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { RawException, Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  requestSpan,
  storeTraces,
} from '@vittas/testing'
import { eq } from 'drizzle-orm'
import { groupErrorsOf } from '../jobs/group-errors'
import { testContext } from '../test-context'

/* Which deploy an error gets as its likely cause, counted from real requests */

const MINUTE = 60_000
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>
let projectId: string

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())
beforeEach(async () => {
  projectId = (await createTestProject(db.postgres, crypto.randomUUID())).project.id
})

const run = () => groupErrorsOf(testContext(db), projectId)

type Traffic = { version?: string; route?: string; error?: RawException; isHandled?: boolean }

/** A request, which fails with the error unless the app handled it */
function request(
  minutesAgo: number,
  { version = '1.0.0', route = '/orders', error, isHandled = false }: Traffic,
): [Span, ...Span[]] {
  const root = requestSpan({
    startMs: NOW - minutesAgo * MINUTE,
    durationMs: 50,
    serviceVersion: version,
    failed: error !== undefined && !isHandled,
    attributes: { 'http.route': route },
  })
  if (!error) return [root]
  const step: Span = {
    ...root,
    spanId: crypto.randomUUID().replaceAll('-', '').slice(0, 16),
    parentSpanId: root.spanId,
    name: 'step',
    kind: 'internal',
    layer: 'provider',
    durationMs: 10,
    failed: true,
    statusMessage: error.message,
    attributes: {},
    exceptions: [error],
  }
  return [root, step]
}

/** Requests spread evenly between `from` and `to` minutes ago */
const requests = (count: number, from: number, to: number, traffic: Traffic = {}) =>
  storeTraces(
    db.clickhouse,
    projectId,
    Array.from({ length: count }, (_, i) => request(from + ((to - from) * i) / count, traffic)),
  )
const fail = (minutesAgo: number, traffic: Traffic) => requests(1, minutesAgo, minutesAgo, traffic)

const deploy = (version: string, minutesAgo: number, filesChanged: string[] = []) =>
  db.postgres.insert(schema.deployment).values({
    projectId,
    service: 'shop',
    environment: 'production',
    version,
    source: 'reported',
    filesChanged,
    deployedAt: new Date(NOW - minutesAgo * MINUTE),
  })

/** The version that the only issue of the project is blamed on */
async function blamed() {
  await run()
  const issues = await db.postgres.query.issue.findMany({
    where: { projectId },
    with: { suspectDeployment: { columns: { version: true } } },
  })
  expect(issues).toHaveLength(1)
  return issues[0]!.suspectDeployment?.version
}

const BROKEN = exceptionIn('pay')

test('a deploy is blamed for an error in one of its first requests, and not for one after many good ones', async () => {
  await requests(200, 600, 100)
  await requests(9, 100, 90, { version: '1.1.0' })
  await fail(89, { version: '1.1.0', error: BROKEN })
  expect(await blamed()).toBe('1.1.0')
})

test('an error after many good requests on the new version is blamed on nobody', async () => {
  await requests(200, 600, 100)
  await requests(20, 100, 90, { version: '1.1.0' })
  await fail(89, { version: '1.1.0', error: BROKEN })
  expect(await blamed()).toBeUndefined()
})

test('only requests to the same route show that it was fine', async () => {
  await requests(200, 600, 100)
  await requests(300, 600, 100, { route: '/health' })
  await requests(300, 100, 90, { version: '1.1.0', route: '/health' })
  await fail(89, { version: '1.1.0', error: BROKEN })
  expect(await blamed()).toBe('1.1.0')
})

test('the route of a long request is known once it ends, and only then shows which deploy is to blame', async () => {
  await requests(200, 600, 100)
  await requests(200, 600, 100, { route: '/exports' })
  await requests(200, 100, 90, { version: '1.1.0' })
  const [whole, step] = request(89, { version: '1.1.0', route: '/exports', error: BROKEN })
  await storeTraces(db.clickhouse, projectId, [[step!]])
  expect(await blamed()).toBeUndefined()
  await storeTraces(db.clickhouse, projectId, [[whole]])
  expect(await blamed()).toBe('1.1.0')
})

test('a route that is rarely called cannot tell a new error from one that nobody had run into yet', async () => {
  await requests(200, 600, 100)
  await requests(5, 600, 110, { route: '/exports' })
  await fail(99, { version: '1.1.0', route: '/exports', error: BROKEN })
  expect(await blamed()).toBeUndefined()
})

describe('on a route that came with the deploy', () => {
  test('every error is blamed on it', async () => {
    await requests(200, 600, 100)
    await requests(100, 100, 60, { version: '1.1.0', route: '/refunds' })
    await fail(59, { version: '1.1.0', route: '/refunds', error: BROKEN })
    expect(await blamed()).toBe('1.1.0')
  })

  test('the deploy is cleared again when the errors began after many good requests', async () => {
    await requests(200, 600, 100)
    await requests(100, 100, 60, { version: '1.1.0', route: '/refunds' })
    await requests(20, 60, 50, { version: '1.1.0', route: '/refunds', error: BROKEN })
    expect(await blamed()).toBeUndefined()
  })

  test('errors from the start stay blamed on it, however many good requests come later', async () => {
    await requests(200, 600, 100)
    await requests(10, 100, 90, { version: '1.1.0', route: '/refunds', error: BROKEN })
    expect(await blamed()).toBe('1.1.0')
    await requests(300, 90, 10, { version: '1.1.0', route: '/refunds' })
    await requests(5, 10, 5, { version: '1.1.0', route: '/refunds', error: BROKEN })
    expect(await blamed()).toBe('1.1.0')
  })

  test('a route that nobody had called before looks like it, so it has to be called soon after the deploy', async () => {
    await requests(200, 600, 100)
    await requests(100, 100, 50, { version: '1.1.0' })
    await fail(49, { version: '1.1.0', route: '/exports', error: BROKEN })
    expect(await blamed()).toBeUndefined()
  })
})

test('the deploy that added Vittas to an app is not blamed for errors that the app had before', async () => {
  // CI told about deploys already
  await deploy('1.0.0', 600)
  await deploy('1.1.0', 100)
  await requests(10, 100, 90, { version: '1.1.0' })
  await fail(89, { version: '1.1.0', error: BROKEN })
  expect(await blamed()).toBeUndefined()
})

test('without versions, the requests after the deploy that CI reported count', async () => {
  await deploy('1.0.0', 600)
  await deploy('1.1.0', 100)
  await requests(200, 590, 101, { version: '' })
  await requests(5, 99, 95, { version: '' })
  await fail(94, { version: '', error: BROKEN })
  expect(await blamed()).toBe('1.1.0')
})

test('without versions, many good requests after the deploy clear it too', async () => {
  await deploy('1.0.0', 600)
  await deploy('1.1.0', 100)
  await requests(200, 590, 101, { version: '' })
  await requests(50, 99, 60, { version: '' })
  await fail(59, { version: '', error: BROKEN })
  expect(await blamed()).toBeUndefined()
})

/** A call that fails outside of any request */
const failAlone = (minutesAgo: number, version: string, error: RawException) => {
  const [root] = request(minutesAgo, { version })
  const call = { name: 'GET flags', kind: 'client', layer: 'external', failed: true } as const
  return storeTraces(db.clickhouse, projectId, [[{ ...root, ...call, attributes: {}, exceptions: [error] }]])
}

test('for an error outside of a request, all requests of the service count', async () => {
  await requests(200, 600, 100)
  await requests(5, 100, 95, { version: '1.1.0' })
  await failAlone(94, '1.1.0', BROKEN)
  expect(await blamed()).toBe('1.1.0')
})

test('an error outside of a request that comes hours after the deploy is blamed on nobody', async () => {
  await requests(200, 600, 200)
  await requests(50, 200, 20, { version: '1.1.0' })
  await failAlone(19, '1.1.0', BROKEN)
  expect(await blamed()).toBeUndefined()
})

describe('an error that the app handles', () => {
  const handled = { error: BROKEN, isHandled: true }

  test('is not blamed on a deploy because it came soon after it', async () => {
    await requests(200, 600, 100)
    await fail(99, { version: '1.1.0', ...handled })
    expect(await blamed()).toBeUndefined()
  })

  test('is blamed on a deploy that changed the code it came from', async () => {
    await requests(200, 600, 100)
    await deploy('1.1.0', 100, ['src/orders.ts'])
    await fail(99, { version: '1.1.0', ...handled })
    expect(await blamed()).toBe('1.1.0')
  })

  test('gets a cause, evidence and a date when requests begin to fail because of it', async () => {
    await requests(200, 600, 100, {})
    await fail(500, handled)
    expect(await blamed()).toBeUndefined()
    await db.postgres
      .update(schema.issue)
      .set({ createdAt: new Date(NOW - 300 * MINUTE) })
      .where(eq(schema.issue.projectId, projectId))
    await fail(99, { version: '1.1.0', error: BROKEN })
    expect(await blamed()).toBe('1.1.0')
    const issue = await db.postgres.query.issue.findFirst({ where: { projectId } })
    expect(issue).toMatchObject({ impact: 'failed', reopenedAt: null })
    expect(issue!.evidence.map(({ type }) => type)).toEqual(['exception', 'deployment'])
    expect(Math.round((NOW - issue!.worsenedAt!.getTime()) / MINUTE)).toBe(99)

    // The deploy stays named while more of them come in
    await requests(5, 98, 90, { version: '1.1.0', error: BROKEN })
    expect(await blamed()).toBe('1.1.0')
  })
})

test('what a library runs into in the background is blamed on nobody', async () => {
  await requests(200, 600, 100)
  const reset: RawException = {
    ...exceptionIn('onEnd', 'read ECONNRESET', 'Error'),
    stacktrace: 'Error: read ECONNRESET\n    at TLSSocket.onConnectEnd (node:_tls_wrap:1730:19)',
  }
  await requests(1, 100, 100, { version: '1.1.0' })
  await failAlone(99, '1.1.0', reset)
  expect(await blamed()).toBeUndefined()
})

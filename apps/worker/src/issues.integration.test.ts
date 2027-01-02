import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import type { ErrorImpact, IssueKind, IssueStatus } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject } from '@vittas/testing'
import { eq } from 'drizzle-orm'
import { saveIssues } from './issues'

const MINUTE = 60_000
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>
let projectId: string

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())
beforeEach(async () => {
  projectId = (await createTestProject(db.postgres, 'Shop')).project.id
})

/** Finds the same issue again, seen `minutesAgo`. Returns whether it is worth a message now. */
async function find(impact: ErrorImpact | null, { minutesAgo = 10, kind = 'error' as IssueKind } = {}) {
  const at = new Date(NOW - minutesAgo * MINUTE)
  const told = await saveIssues(db.postgres, [
    {
      projectId,
      kind,
      fingerprint: 'f1',
      title: 'Error: read ECONNRESET',
      service: 'shop',
      environment: 'production',
      impact,
      evidence: [],
      firstSeenAt: at,
      lastSeenAt: at,
    },
  ])
  return told.length > 0
}
const mark = (status: IssueStatus, minutesAgo = 5) =>
  db.postgres
    .update(schema.issue)
    .set({ status, resolvedAt: status === 'resolved' ? new Date(NOW - minutesAgo * MINUTE) : null })
    .where(eq(schema.issue.projectId, projectId))

test.each<ErrorImpact>(['unknown', 'failed', 'uncaught'])(
  'a new error that is %s is worth a message, and only once',
  async (impact) => {
    expect(await find(impact)).toBe(true)
    expect(await find(impact, { minutesAgo: 1 })).toBe(false)
    expect(await find('uncaught')).toBe(false)
  },
)

test.each<ErrorImpact>(['background', 'handled'])(
  'a new error that is %s is not worth a message until it fails something',
  async (impact) => {
    expect(await find(impact)).toBe(false)
    expect(await find('handled')).toBe(false)
    expect(await find('failed')).toBe(true)
    expect(await find('failed')).toBe(false)
    // What it did before is not forgotten, so this is nothing new
    expect(await find(impact)).toBe(false)
    expect(await find('failed')).toBe(false)
  },
)

test('an error that comes back after it was resolved is worth a message again, unless the app handles it now', async () => {
  await find('failed')
  await mark('resolved')
  expect(await find('failed')).toBe(false)
  expect(await find('handled', { minutesAgo: 4 })).toBe(false)
  expect(await find('failed', { minutesAgo: 3 })).toBe(true)
  await mark('resolved', 2)
  expect(await find('failed', { minutesAgo: 1 })).toBe(true)
})

test('an ignored issue is never worth a message', async () => {
  await find('handled')
  await mark('ignored')
  expect(await find('failed')).toBe(false)
})

test('the other kinds of issue are worth a message when they are new and when they come back', async () => {
  const kind = 'latency_regression'
  expect(await find(null, { kind })).toBe(true)
  expect(await find(null, { kind })).toBe(false)
  await mark('resolved')
  expect(await find(null, { kind, minutesAgo: 1 })).toBe(true)
})

test('tells which issue it was, with what a rule about issues needs', async () => {
  const at = new Date(NOW)
  const issues = ['first', 'second'].map((fingerprint) => ({
    projectId,
    kind: 'error' as const,
    fingerprint,
    title: fingerprint,
    service: 'shop',
    environment: 'production',
    routeId: 'r1',
    impact: fingerprint === 'first' ? ('failed' as const) : ('handled' as const),
    evidence: [],
    firstSeenAt: at,
    lastSeenAt: at,
  }))
  expect(await saveIssues(db.postgres, issues)).toMatchObject([
    { projectId, kind: 'error', environment: 'production', routeId: 'r1' },
  ])
})

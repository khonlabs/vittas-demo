import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import type { IssuesPage, PageAddress } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject } from '@vittas/testing'
import { eq } from 'drizzle-orm'
import { listIssues, setIssueStatus } from './issues'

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

type Values = Partial<typeof schema.issue.$inferInsert> & { title: string; minutesAgo?: number }

const save = async (...issues: Values[]) => {
  const saved = await db.postgres
    .insert(schema.issue)
    .values(
      issues.map(({ minutesAgo = 1, ...values }) => {
        const at = new Date(NOW - minutesAgo * MINUTE)
        return {
          projectId,
          kind: 'error' as const,
          fingerprint: values.title,
          service: 'shop',
          environment: 'production',
          impact: 'failed' as const,
          evidence: [],
          firstSeenAt: at,
          lastSeenAt: at,
          ...values,
        }
      }),
    )
    .returning({ id: schema.issue.id })
  return saved.map(({ id }) => id)
}
const titlesOf = ({ items }: IssuesPage) => items.map(({ title }) => title)
const titles = async (selection: Parameters<typeof listIssues>[2] = {}) =>
  titlesOf(await listIssues(db.postgres, projectId, selection))

test('an open issue is on the list, however many others were seen after it', async () => {
  const ignored = Array.from({ length: 600 }, (_, i) => ({
    title: `Ignored ${i}`,
    status: 'ignored' as const,
  }))
  await save({ title: 'Checkout is down', minutesAgo: 30 }, ...ignored)
  const page = await listIssues(db.postgres, projectId, {})
  expect(page.items.map(({ title }) => title)).toEqual(['Checkout is down'])
  expect(page.counts).toEqual({ open: 1, background: 0, resolved: 0, ignored: 600 })
})

test('errors that the app handled come after all others, and those in the background have a list of their own', async () => {
  await save(
    { title: 'Reset of a library', impact: 'background', minutesAgo: 1 },
    { title: 'Handled', impact: 'handled', minutesAgo: 2 },
    { title: 'Slower', kind: 'latency_regression', impact: null, minutesAgo: 3 },
    { title: 'Failed', minutesAgo: 4 },
    { title: 'Nobody knows', impact: 'unknown', minutesAgo: 5 },
  )
  expect(await titles()).toEqual(['Slower', 'Failed', 'Nobody knows', 'Handled'])
  expect(await titles({ view: 'background' })).toEqual(['Reset of a library'])
  const { counts, open } = await listIssues(db.postgres, projectId, {})
  expect(counts).toMatchObject({ open: 4, background: 1 })
  expect(open).toEqual([{ service: 'shop', count: 4, broken: 2, handled: 1, fromDeploy: 0 }])
})

test('filters change what every list has and how many, but not how many are open', async () => {
  await save(
    { title: 'TypeError: x is undefined', evidence: [] },
    { title: 'Card 100% refused', service: 'billing' },
    { title: 'Card expired', service: 'billing', status: 'resolved' },
    { title: 'Slower', kind: 'latency_regression', impact: null, environment: 'staging' },
  )
  const cards = await listIssues(db.postgres, projectId, { q: 'CARD' })
  expect(cards.items.map(({ title }) => title)).toEqual(['Card 100% refused'])
  expect(cards.counts).toMatchObject({ open: 1, resolved: 1 })
  expect(cards.open.reduce((sum, { count }) => sum + count, 0)).toBe(3)

  // These mean something else in a pattern of SQL
  expect(await titles({ q: '100%' })).toEqual(['Card 100% refused'])
  expect(await titles({ q: 'x_is' })).toEqual([])
  expect(await titles({ kind: 'latency_regression' })).toEqual(['Slower'])
  expect(await titles({ environment: 'production', service: 'billing' })).toEqual(['Card 100% refused'])
  expect(await titles({ view: 'resolved' })).toEqual(['Card expired'])
})

test('a long list has pages, and after the last one was emptied it shows the one before', async () => {
  const ids = await save(...Array.from({ length: 5 }, (_, i) => ({ title: `Error ${i}`, minutesAgo: i })))
  const read = (page?: PageAddress) => listIssues(db.postgres, projectId, { pageSize: 2, page })
  const first = await read()
  expect(titlesOf(first)).toEqual(['Error 0', 'Error 1'])
  const second = await read(first.next!)
  const last = await read(second.next!)
  expect(last).toMatchObject({ start: 4, total: 5, next: null, items: [{ title: 'Error 4' }] })
  expect(titlesOf(await read(last.previous!))).toEqual(titlesOf(second))

  await db.postgres.update(schema.issue).set({ status: 'resolved' }).where(eq(schema.issue.id, ids[4]!))
  expect(await read(second.next!)).toMatchObject({ start: 2, total: 4, next: null, items: second.items })
  expect(await listIssues(db.postgres, projectId, { view: 'ignored', page: second.next! })).toMatchObject({
    total: 0,
    items: [],
    previous: null,
    next: null,
  })
})

test('an issue that someone ignored before a message about it went out is no news when it is opened again', async () => {
  const { alertIssue, alertRule, issue } = schema
  await save({ title: 'Known' }, { title: 'New' })
  const { organizationId } = (await db.postgres.query.project.findFirst({ where: { id: projectId } }))!
  const { id: userId } = (await db.postgres.query.user.findFirst())!
  const [rule] = await db.postgres
    .insert(alertRule)
    .values({
      organizationId,
      name: 'New issues',
      condition: { metric: 'newIssue', environment: null, routeId: null, kinds: ['error'] },
    })
    .returning()
  const issues = await db.postgres.select().from(issue).where(eq(issue.projectId, projectId))
  await db.postgres.insert(alertIssue).values(issues.map(({ id }) => ({ ruleId: rule!.id, issueId: id })))

  for (const status of ['ignored', 'open'] as const)
    await setIssueStatus(db.postgres, projectId, eq(issue.title, 'Known'), { status, userId })
  const waiting = await db.postgres
    .select({ title: issue.title })
    .from(alertIssue)
    .innerJoin(issue, eq(issue.id, alertIssue.issueId))
  expect(waiting).toEqual([{ title: 'New' }])
})

test('going through the open issues shows each one once, while new ones arrive and others happen again', async () => {
  const at = (i: number) => ({ title: `Error ${i}`, minutesAgo: 100 + Math.floor(i / 3) })
  const handled = (i: number) => ({ ...at(i), title: `Handled ${i}`, impact: 'handled' as const })
  const ids = await save(
    ...Array.from({ length: 12 }, (_, i) => at(i)),
    ...Array.from({ length: 6 }, (_, i) => handled(i)),
  )
  const seen: string[] = []
  let page: PageAddress | undefined
  for (let round = 0; ; round++) {
    const found = await listIssues(db.postgres, projectId, { pageSize: 5, page })
    seen.push(...titlesOf(found))
    if (!found.next) break
    page = found.next
    await save({ title: `New ${round}`, minutesAgo: 1 })
    // It was on the first page, and goes to the top of it
    await db.postgres
      .update(schema.issue)
      .set({ lastSeenAt: new Date() })
      .where(eq(schema.issue.id, ids[round]!))
  }
  expect(seen).toHaveLength(18)
  expect(new Set(seen).size).toBe(18)
  expect(seen.slice(12).every((title) => title.startsWith('Handled'))).toBe(true)
})

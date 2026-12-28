import { afterAll, beforeAll, expect, test } from 'bun:test'
import { rawAs } from '@vittas/clickhouse'
import { SAMPLE_PROJECT } from '@vittas/contracts'
import { recreateSampleProject, schema } from '@vittas/postgres'
import { SCENARIOS } from '@vittas/simulator'
import {
  createTestDatabases,
  createTestProject,
  logLine,
  metricPoint,
  requestSpan,
  startIngest,
  storeLogs,
  storeMetrics,
  storeTrace,
} from '@vittas/testing'
import { eq, sql } from 'drizzle-orm'
import { testContext } from '../test-context'
import { prepareSamples } from './prepare-samples'
import { removeDeletedTelemetry } from './remove-deleted-telemetry'

const SCENARIO = SCENARIOS.find(({ name }) => name === SAMPLE_PROJECT)!

let db: Awaited<ReturnType<typeof createTestDatabases>>
let ingest: Awaited<ReturnType<typeof startIngest>>
let organizationId: string

const context = () => testContext(db)

beforeAll(async () => {
  db = await createTestDatabases()
  ingest = await startIngest(db.env)
  organizationId = (await createTestProject(db.postgres, 'Shop')).project.organizationId
})
afterAll(async () => {
  await ingest.stop()
  await db.drop()
})

const createSample = async () => {
  const sample = { organizationId, name: SAMPLE_PROJECT, sample: 'preparing' } as const
  return (await recreateSampleProject(db.postgres, sample)).project.id
}

const statusOf = async (id: string) => (await db.postgres.query.project.findFirst({ where: { id } }))?.sample

type Table = 'requests' | 'spans' | 'logs' | 'metric_points' | 'service_versions' | 'usage_1d'

async function countIn(table: Table, projectId: string) {
  const [row] = await db.clickhouse.query
    .table(table)
    .select([rawAs<number, 'rows'>('count()', 'rows')])
    .where('project_id', 'eq', projectId)
    .execute()
  return Number(row!.rows)
}

test('when the receiver is not ready the sample project waits, and the next round fills it with data and detected issues', async () => {
  const id = await createSample()
  await prepareSamples('http://localhost:1').run(context())
  expect(await statusOf(id)).toBe('preparing')

  // People can already change it while it is being filled
  await db.postgres.update(schema.project).set({ name: 'My demo' }).where(eq(schema.project.id, id))

  await prepareSamples(ingest.endpoint).run(context())
  expect(await statusOf(id)).toBe('ready')
  const issues = await db.postgres.query.issue.findMany({ where: { projectId: id } })
  for (const { kind, route } of SCENARIO.problems)
    expect(issues).toContainEqual(
      expect.objectContaining({ kind, title: expect.stringMatching(`^${RegExp.escape(route)} `) }),
    )
  for (const table of ['logs', 'metric_points'] as const) expect(await countIn(table, id)).toBeGreaterThan(0)
}, 60_000)

test('when the previous round stopped halfway, doing it again leaves one set of data', async () => {
  const id = await createSample()
  await prepareSamples(ingest.endpoint).run(context())
  const { deployment } = schema
  const deploys = () => db.postgres.$count(deployment, eq(deployment.projectId, id))
  const before = { requests: await countIn('requests', id), deploys: await deploys() }
  expect(before.requests).toBeGreaterThan(0)
  expect(before.deploys).toBeGreaterThan(0)

  // The worker was down for a day meanwhile, and the data always ends now
  await db.postgres
    .update(deployment)
    .set({ deployedAt: sql`${deployment.deployedAt} - interval '1 day'` })
    .where(eq(deployment.projectId, id))
  await db.postgres.update(schema.project).set({ sample: 'preparing' }).where(eq(schema.project.id, id))
  await prepareSamples(ingest.endpoint).run(context())
  expect({ requests: await countIn('requests', id), deploys: await deploys() }).toEqual(before)
}, 60_000)

test('deletes telemetry of deleted projects without touching the others', async () => {
  const deleted = (await createTestProject(db.postgres, 'Old')).project.id
  const kept = (await createTestProject(db.postgres, 'Kept')).project.id
  for (const id of [deleted, kept]) {
    await storeTrace(db.clickhouse, id, [requestSpan()])
    await storeLogs(db.clickhouse, id, [logLine()])
    await storeMetrics(db.clickhouse, id, [metricPoint()])
  }
  // An app that got no request yet still sends logs
  const neverCalled = crypto.randomUUID()
  await storeLogs(db.clickhouse, neverCalled, [logLine()])
  await db.postgres.delete(schema.project).where(eq(schema.project.id, deleted))

  await removeDeletedTelemetry.run(context())
  for (const table of ['requests', 'spans', 'logs', 'metric_points', 'service_versions'] as const) {
    expect(await countIn(table, deleted)).toBe(0)
    expect(await countIn(table, kept)).toBe(1)
  }
  expect(await countIn('usage_1d', deleted)).toBe(0)
  expect(await countIn('logs', neverCalled)).toBe(0)
})

test('leaves the telemetry of a running import alone, because its projects come last', async () => {
  const project = crypto.randomUUID()
  await storeTrace(db.clickhouse, project, [requestSpan()])
  const { telemetryImport } = schema
  await db.postgres.insert(telemetryImport).values({ until: new Date(), projectsToCome: [project] })
  await removeDeletedTelemetry.run(context())
  expect(await countIn('requests', project)).toBe(1)

  await db.postgres.update(telemetryImport).set({ projectsToCome: null })
  await removeDeletedTelemetry.run(context())
  expect(await countIn('requests', project)).toBe(0)
})

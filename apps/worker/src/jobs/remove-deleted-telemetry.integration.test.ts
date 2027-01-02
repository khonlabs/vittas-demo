import { afterAll, beforeAll, expect, test } from 'bun:test'
import { rawAs } from '@vittas/clickhouse'
import { createTestDatabases, createTestProject, requestSpan, storeTrace } from '@vittas/testing'
import { testContext } from '../test-context'
import { removeDeletedTelemetry } from './remove-deleted-telemetry'

let db: Awaited<ReturnType<typeof createTestDatabases>>
beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

async function requestsOf(projectId: string) {
  const [row] = await db.clickhouse.query
    .table('requests')
    .select([rawAs<number, 'rows'>('count()', 'rows')])
    .where('project_id', 'eq', projectId)
    .execute()
  return Number(row!.rows)
}

test('a PostgreSQL that lost everything costs no telemetry, so a restored backup finds it again', async () => {
  const projectId = crypto.randomUUID()
  await storeTrace(db.clickhouse, projectId, [requestSpan()])
  await removeDeletedTelemetry.run(testContext(db))
  expect(await requestsOf(projectId)).toBe(1)

  // With an account, a project that is missing was deleted
  const { project } = await createTestProject(db.postgres, 'Shop')
  await storeTrace(db.clickhouse, project.id, [requestSpan()])
  await removeDeletedTelemetry.run(testContext(db))
  expect(await requestsOf(projectId)).toBe(0)
  expect(await requestsOf(project.id)).toBe(1)
})

import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { SharedContent } from '@vitthas/contracts'
import { schema } from '@vitthas/postgres'
import { createTestDatabases, createTestProject } from '@vitthas/testing'
import { testContext } from '../test-context'
import { forgetExpiredShares } from './forget-expired-shares'

let db: Awaited<ReturnType<typeof createTestDatabases>>

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

test('the copy behind a public link is deleted once the link has expired', async () => {
  const { project } = await createTestProject(db.postgres)
  const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000)
  // The job never looks inside
  const content = {} as SharedContent
  await db.postgres.insert(schema.shareLink).values([
    { projectId: project.id, content, title: 'expired', expiresAt: inMinutes(-1) },
    { projectId: project.id, content, title: 'open', expiresAt: inMinutes(1) },
  ])
  await forgetExpiredShares.run(testContext(db))

  const left = await db.postgres.query.shareLink.findMany()
  expect(left.map(({ title }) => title)).toEqual(['open'])
})

import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject, requestSpan, storeTraces } from '@vittas/testing'
import { detectIssues } from '../jobs/detect-issues'
import { testContext } from '../test-context'

/* One service in several environments, and deploys that go back. `detect-issues.integration.test.ts` has the rest. */

const MINUTE = 60_000
const HOUR = 60
const NOW = Math.floor(Date.now() / MINUTE) * MINUTE

let db: Awaited<ReturnType<typeof createTestDatabases>>

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

async function createOrders() {
  const { project } = await createTestProject(db.postgres, 'Shop')
  return {
    deploy: (environment: string, version: string, minutesAgo: number) =>
      db.postgres.insert(schema.deployment).values({
        projectId: project.id,
        service: 'orders',
        environment,
        version,
        source: 'reported',
        deployedAt: new Date(NOW - minutesAgo * MINUTE),
      }),
    /** 60 requests between `from` and `to` minutes ago, with slightly varying speed */
    traffic: (
      environment: string,
      serviceVersion: string,
      from: number,
      to: number,
      ms: number,
      attributes?: Span['attributes'],
    ) =>
      storeTraces(
        db.clickhouse,
        project.id,
        Array.from({ length: 60 }, (_, i) => [
          requestSpan({
            startMs: NOW - (from + ((to - from) * i) / 60) * MINUTE,
            durationMs: ms * (0.9 + (i % 5) * 0.05),
            service: 'orders',
            serviceVersion,
            environment,
            attributes,
          }),
        ]),
      ),
    detect: async () => {
      await detectIssues.run(testContext(db))
      const issues = await db.postgres.query.issue.findMany({
        where: { projectId: project.id },
        with: { suspectDeployment: true },
        orderBy: { firstSeenAt: 'asc' },
      })
      return issues.map(({ kind, suspectDeployment, lastSeenAt }) => ({
        kind,
        deploy: `${suspectDeployment?.version} on ${suspectDeployment?.environment}`,
        lastSeen: Math.round((NOW - lastSeenAt.getTime()) / MINUTE),
      }))
    },
  }
}

test('a deploy that made production slower is found although it slowed staging down by more, shortly before', async () => {
  const orders = await createOrders()
  await orders.deploy('staging', '2', 90)
  await orders.deploy('production', '2', 60)
  await orders.traffic('staging', '1', 150, 90, 50)
  await orders.traffic('staging', '2', 87, 5, 260)
  await orders.traffic('production', '1', 150, 60, 50)
  await orders.traffic('production', '2', 57, 5, 250)
  expect(await orders.detect()).toMatchObject([
    { kind: 'latency_regression', deploy: '2 on staging' },
    { kind: 'latency_regression', deploy: '2 on production' },
  ])
})

test('a route with few requests is compared over a day in production, whatever was deployed to staging', async () => {
  const orders = await createOrders()
  await orders.deploy('staging', '2', 12.5 * HOUR)
  await orders.deploy('production', '2', 12 * HOUR)
  await orders.traffic('production', '1', 32 * HOUR, 12 * HOUR, 50)
  await orders.traffic('production', '2', 12 * HOUR - 3, 5, 400)
  expect(await orders.detect()).toMatchObject([{ kind: 'latency_regression', deploy: '2 on production' }])
})

test('after going back to the version before, a slow route was last seen when the bad version stopped', async () => {
  const orders = await createOrders()
  await orders.traffic('production', '1', 150, 90, 50)
  await orders.deploy('production', '2', 90)
  await orders.traffic('production', '2', 87, 45, 250)
  expect(await orders.detect()).toMatchObject([{ deploy: '2 on production', lastSeen: 46 }])

  await orders.deploy('production', '1', 44)
  await orders.traffic('production', '1', 44, 1, 50)
  expect(await orders.detect()).toMatchObject([{ deploy: '2 on production', lastSeen: 46 }])
})

test('a slow route is still seen while a later version is just as slow', async () => {
  const orders = await createOrders()
  await orders.deploy('production', '2', 90)
  await orders.deploy('production', '3', 44)
  await orders.traffic('production', '1', 150, 90, 50)
  await orders.traffic('production', '2', 87, 45, 250)
  await orders.traffic('production', '3', 44, 1, 250)
  expect(await orders.detect()).toMatchObject([{ deploy: '2 on production', lastSeen: 2 }])
})

test('callers who left before the answer do not make a route slower, however long they waited', async () => {
  const orders = await createOrders()
  await orders.deploy('production', '2', 60)
  await orders.traffic('production', '1', 150, 60, 50)
  await orders.traffic('production', '2', 57, 5, 50)
  await orders.traffic('production', '2', 57, 5, 900, { 'http.response.status_code': '' })
  expect(await orders.detect()).toEqual([])
})

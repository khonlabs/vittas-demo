import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject, requestSpan, storeTraces } from '@vittas/testing'
import { insightsOf } from './insights'

const MINUTE = 60_000
const HOUR = 60
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

/** A project where version 2 replaced version 1 at `deployed` minutes ago, and the worker found that it made a route worse */
async function shopWithBadDeploy(deployed: number) {
  const { project } = await createTestProject(db.postgres, 'Shop')

  const traffic = (serviceVersion: string, from: number, to: number, span: Partial<Span>) =>
    storeTraces(
      db.clickhouse,
      project.id,
      Array.from({ length: 60 }, (_, i) => [
        requestSpan({ ...span, serviceVersion, startMs: NOW - (from + ((to - from) * i) / 60) * MINUTE }),
      ]),
    )

  const deploy = async (version: string, minutesAgo: number, environment = 'production') => {
    const [row] = await db.postgres
      .insert(schema.deployment)
      .values({
        projectId: project.id,
        service: 'shop',
        environment,
        version,
        source: 'detected',
        deployedAt: new Date(NOW - minutesAgo * MINUTE),
      })
      .returning({ id: schema.deployment.id })
    return row!.id
  }

  await deploy('1', deployed + 60)
  const bad = await deploy('2', deployed)
  const [first] = await traffic('1', deployed + 60, deployed, { durationMs: 50 })
  await db.postgres.insert(schema.issue).values({
    projectId: project.id,
    kind: 'latency_regression',
    fingerprint: 'slower',
    title: 'GET /orders got slower',
    service: 'shop',
    environment: 'production',
    routeId: first!.requests[0]!.route.id,
    evidence: [],
    suspectDeploymentId: bad,
    firstSeenAt: new Date(NOW - deployed * MINUTE),
    lastSeenAt: new Date(NOW - 10 * MINUTE),
  })
  return {
    traffic,
    deploy,
    /** What the overview says is worse now */
    worseNow: async () => {
      const insights = await insightsOf(
        db,
        { id: project.id, healthCheckPaths: [] },
        { from: NOW - 24 * HOUR * MINUTE, to: NOW },
      )
      return insights.map(({ deploy, route }) => ({
        deploy: deploy.version,
        verdict: route.verdict,
        p95: [route.before.p95, route.after.p95],
      }))
    },
  }
}

test.each([['the next version'], ['going back to the version before']])(
  'a route is not worse anymore after it was fixed by %s',
  async (fix) => {
    const shop = await shopWithBadDeploy(90)
    await shop.traffic('2', 87, 31, { durationMs: 200 })
    expect(await shop.worseNow()).toEqual([{ deploy: '2', verdict: 'slower', p95: [50, 200] }])

    const version = fix === 'the next version' ? '3' : '1'
    await shop.deploy(version, 30)
    await shop.traffic(version, 30, 0, { durationMs: 50 })
    expect(await shop.worseNow()).toEqual([])
  },
)

test('a route that later versions left worse has the numbers of the one that runs now', async () => {
  const shop = await shopWithBadDeploy(90)
  await shop.traffic('2', 87, 31, { durationMs: 200 })
  await shop.deploy('3', 30)
  await shop.traffic('3', 30, 0, { durationMs: 400 })
  // What staging runs says nothing about production
  await shop.deploy('4', 15, 'staging')
  await shop.traffic('4', 15, 0, { durationMs: 50, environment: 'staging' })
  expect(await shop.worseNow()).toEqual([{ deploy: '2', verdict: 'slower', p95: [50, 400] }])
})

test('a route that nobody called for hours is still as it was after the deploy', async () => {
  const shop = await shopWithBadDeploy(5 * HOUR)
  await shop.traffic('2', 5 * HOUR - 3, 4 * HOUR, { durationMs: 200 })
  expect(await shop.worseNow()).toEqual([{ deploy: '2', verdict: 'slower', p95: [50, 200] }])
})

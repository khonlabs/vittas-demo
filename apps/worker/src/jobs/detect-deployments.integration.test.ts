import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject, requestSpan, storeTrace, storeTraces } from '@vittas/testing'
import { testContext } from '../test-context'
import { detectDeployments, detectDeploysOf } from './detect-deployments'

let db: Awaited<ReturnType<typeof createTestDatabases>>

const MINUTE = 60_000
const NOW = Date.now()

const run = () => detectDeployments.run(testContext(db))

const newProject = async () => (await createTestProject(db.postgres)).project.id

const deploysOf = (projectId: string) =>
  db.postgres.query.deployment.findMany({
    columns: { service: true, environment: true, version: true, source: true, deployedAt: true },
    where: { projectId },
    orderBy: { deployedAt: 'asc' },
  })

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

test('a version seen for the first time becomes a deploy at the time of its first request', async () => {
  const projectId = await newProject()
  const receive = (serviceVersion: string, startMs: number) =>
    storeTrace(db.clickhouse, projectId, [requestSpan({ serviceVersion, startMs })])
  await receive('1.0.0', NOW)
  await receive('1.0.0', NOW - MINUTE)
  await receive('', NOW)
  await run()
  await receive('1.1.0', NOW + MINUTE)
  await run()

  const common = { service: 'shop', environment: 'production', source: 'detected' as const }
  expect(await deploysOf(projectId)).toEqual([
    { ...common, version: '1.0.0', deployedAt: new Date(NOW - MINUTE) },
    { ...common, version: '1.1.0', deployedAt: new Date(NOW + MINUTE) },
  ])
})

test('does not add what CI reported already, and ignores telemetry of deleted projects', async () => {
  const projectId = await newProject()
  await db.postgres.insert(schema.deployment).values({
    projectId,
    service: 'shop',
    environment: 'production',
    version: '1.2.0',
    source: 'reported',
    deployedAt: new Date(NOW),
  })
  await storeTrace(db.clickhouse, projectId, [
    requestSpan({ serviceVersion: '1.2.0', startMs: NOW + 2 * MINUTE }),
  ])
  await storeTrace(db.clickhouse, crypto.randomUUID(), [requestSpan({ serviceVersion: '9.9.9' })])
  await run()
  expect(await deploysOf(projectId)).toMatchObject([{ version: '1.2.0', source: 'reported' }])
})

describe('when an older version runs again', () => {
  /** One request a minute between `from` and `to` minutes ago */
  const traffic = (
    projectId: string,
    serviceVersion: string,
    from: number,
    to: number,
    span?: Partial<Span>,
  ) =>
    storeTraces(
      db.clickhouse,
      projectId,
      Array.from({ length: from - to }, (_, i) => [
        requestSpan({ serviceVersion, startMs: NOW - (from - i) * MINUTE, ...span }),
      ]),
    )
  const versionsOf = async (projectId: string) =>
    (await deploysOf(projectId)).map(({ version, deployedAt }) => [
      version,
      (NOW - deployedAt.getTime()) / MINUTE,
    ])

  test('going back to it is a deploy, and so is trying the newer one again', async () => {
    const projectId = await newProject()
    await traffic(projectId, '1', 120, 90)
    await traffic(projectId, '2', 92, 60)
    await run()
    await traffic(projectId, '1', 61, 30)
    await run()
    expect(await versionsOf(projectId)).toEqual([
      ['1', 120],
      ['2', 92],
      ['1', 61],
    ])

    await traffic(projectId, '2', 30, 0)
    // Several jobs look for deploys, and can do so at the same moment
    await Promise.all([run(), detectDeploysOf(testContext(db), projectId), run()])
    expect((await versionsOf(projectId)).slice(3)).toEqual([['2', 30]])
  })

  test('all of it is found when the worker was stopped meanwhile', async () => {
    const projectId = await newProject()
    await traffic(projectId, '1', 60, 40)
    await traffic(projectId, '2', 40, 20)
    await traffic(projectId, '1', 20, 0)
    await run()
    expect(await versionsOf(projectId)).toEqual([
      ['1', 60],
      ['2', 40],
      ['1', 20],
    ])
  })

  test('a rollback that CI reported is not added again', async () => {
    const projectId = await newProject()
    await traffic(projectId, '1', 90, 60)
    await traffic(projectId, '2', 60, 30)
    await run()
    await db.postgres.insert(schema.deployment).values({
      projectId,
      service: 'shop',
      environment: 'production',
      version: '1',
      source: 'reported',
      deployedAt: new Date(NOW - 31 * MINUTE),
    })
    await run()
    await traffic(projectId, '1', 30, 0)
    await run()
    expect(await versionsOf(projectId)).toEqual([
      ['1', 90],
      ['2', 60],
      ['1', 31],
    ])
  })

  test('the end of a canary release is no deploy', async () => {
    const projectId = await newProject()
    await traffic(projectId, '1', 300, 0)
    await traffic(projectId, '2', 240, 60)
    await run()
    expect(await versionsOf(projectId)).toEqual([
      ['1', 300],
      ['2', 240],
    ])
  })

  test('a process that was only quiet while another version ran was not deployed again', async () => {
    const projectId = await newProject()
    // Staging and production that send the same names, or a canary release with few clients
    await traffic(projectId, '1', 120, 90, { instance: 'production-1' })
    await traffic(projectId, '2', 90, 60, { instance: 'staging-1' })
    await traffic(projectId, '1', 30, 0, { instance: 'production-1' })
    await run()
    expect(await versionsOf(projectId)).toEqual([
      ['1', 120],
      ['2', 90],
    ])
  })
})

test('11,000 versions are no problem, and one project that fails does not stop the others', async () => {
  const [broken, busy] = [await newProject(), await newProject()]
  const row = { service: 'shop', environment: 'dev', framework: 'express' }
  const seenAt = (minutesAgo: number) => {
    const at = new Date(NOW - minutesAgo * MINUTE).toISOString()
    return { first_seen: at, last_seen: at }
  }
  await db.clickhouse.client.insert({
    table: 'service_versions',
    values: [
      // PostgreSQL has no text with this character
      { project_id: broken, ...row, service_version: '1\0', ...seenAt(1) },
      ...Array.from({ length: 11_000 }, (_, i) => ({
        project_id: busy,
        ...row,
        service_version: `v${i}`,
        ...seenAt(i),
      })),
    ],
    format: 'JSONEachRow',
  })
  const failures: unknown[] = []
  const log = { ...testContext(db).log, error: (_: string, about?: object) => void failures.push(about) }
  await detectDeployments.run(testContext(db, { log }))
  expect(failures).toMatchObject([{ projectId: broken }])
  expect(await db.postgres.$count(schema.deployment)).toBeGreaterThan(11_000)
}, 30_000)

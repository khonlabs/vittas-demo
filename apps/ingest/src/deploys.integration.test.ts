import { afterAll, beforeAll, expect, test } from 'bun:test'
import { ReportDeployInputSchema } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestProject, requestSpan, storeTrace } from '@vittas/testing'
import { reportDeploy } from './deploys'

const MINUTE = 60_000
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

async function newProject() {
  const { id } = (await createTestProject(db.postgres)).project
  return {
    /** As CI sends it to POST /v1/deploys */
    report: (version: string, rest = {}) =>
      reportDeploy(db, id, ReportDeployInputSchema.parse({ service: 'shop', version, ...rest })),
    detected: (version: string, minutesAgo: number) =>
      db.postgres.insert(schema.deployment).values({
        projectId: id,
        service: 'shop',
        environment: 'default',
        version,
        source: 'detected',
        deployedAt: new Date(NOW - minutesAgo * MINUTE),
      }),
    receive: (environment: string, minutesAgo: number) =>
      storeTrace(db.clickhouse, id, [requestSpan({ environment, startMs: NOW - minutesAgo * MINUTE })]),
    deploys: () =>
      db.postgres.query.deployment.findMany({
        columns: { version: true, environment: true, source: true, message: true, deployedAt: true },
        where: { projectId: id },
        orderBy: { deployedAt: 'asc' },
      }),
  }
}

test('CI adds its details to a deploy that was already seen, and to one that it reported before', async () => {
  const { report, detected, deploys } = await newProject()
  await detected('1', 20)
  await detected('2', 10)
  await report('2', { message: 'Add search' })
  await report('3', { message: 'First try' })
  // A pipeline that runs again, and one for each machine at the same moment
  await Promise.all([report('3', { message: 'Fix cart' }), report('3', { message: 'Fix cart' })])
  expect(await deploys()).toMatchObject([
    { version: '1', source: 'detected', message: null },
    { version: '2', source: 'reported', message: 'Add search', deployedAt: new Date(NOW - 10 * MINUTE) },
    { version: '3', source: 'reported', message: 'Fix cart' },
  ])
})

test('going back to an older version is a deploy of its own, and the first one stays as it was', async () => {
  const { report, detected, deploys } = await newProject()
  await detected('1', 20)
  await detected('2', 10)
  await Promise.all([report('1', { message: 'Roll back' }), report('1', { message: 'Roll back' })])
  expect(await deploys()).toMatchObject([
    { version: '1', source: 'detected', message: null, deployedAt: new Date(NOW - 20 * MINUTE) },
    { version: '2' },
    { version: '1', source: 'reported', message: 'Roll back' },
  ])
})

test('a report of the past finds its deploy, and sets the time that it gives', async () => {
  const { report, detected, deploys } = await newProject()
  await detected('1', 20)
  await detected('2', 10)
  const deployedAt = new Date(NOW - 21 * MINUTE)
  await report('1', { message: 'Open the shop', deployedAt: deployedAt.toISOString() })
  expect(await deploys()).toMatchObject([
    { version: '1', message: 'Open the shop', deployedAt },
    { version: '2' },
  ])
})

test('a report without an environment is for the one that the service runs in', async () => {
  const { report, receive, deploys } = await newProject()
  await report('1')
  await receive('live', 10 * 24 * 60)
  await receive('production', 5)
  await report('2')
  expect(await deploys()).toMatchObject([
    // Nothing is known about a service that sent nothing yet
    { version: '1', environment: 'default' },
    { version: '2', environment: 'production' },
  ])

  await receive('staging', 1)
  await expect(report('3')).rejects.toThrow(
    'shop runs in production and staging. Say in "environment" which one this deploy is for.',
  )
  await report('3', { environment: 'staging' })
  // Some requests come from an app that names no environment, just like the report
  await receive('default', 1)
  await report('4')
  expect((await deploys()).slice(2)).toMatchObject([{ environment: 'staging' }, { environment: 'default' }])
})

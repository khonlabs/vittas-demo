import { afterAll, beforeAll, expect, test } from 'bun:test'
import { EmailSetting } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { createTestDatabases, createTestOrganization, createTestProject } from '@vittas/testing'
import { testContext } from '../test-context'
import { deliverNotifications } from './deliver-notifications'

let db: Awaited<ReturnType<typeof createTestDatabases>>
beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

test('a place that does not answer leaves room for messages to other places', async () => {
  const arrived = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<void>()
  const receiver = Bun.serve({
    port: 0,
    async fetch({ url }) {
      if (url.endsWith('/silent')) await answer.promise
      else arrived.resolve()
      return new Response('ok')
    },
  })
  const { id: projectId, organizationId } = (await createTestProject(db.postgres)).project
  const [silent, fine] = await db.postgres
    .insert(schema.destination)
    .values(
      ['silent', 'fine'].map((path) => ({
        organizationId,
        kind: 'webhook' as const,
        name: path,
        target: `${receiver.url}${path}`,
      })),
    )
    .returning()

  const condition = { metric: 'errorRate', environment: null, threshold: 5, windowMinutes: 15 } as const
  // Messages of one rule would wait for each other
  const rules = await db.postgres
    .insert(schema.alertRule)
    .values(Array.from({ length: 101 }, () => ({ organizationId, name: 'Failing', ...condition })))
    .returning()
  const incidents = await db.postgres
    .insert(schema.alertIncident)
    .values(rules.map(({ id }) => ({ ruleId: id, projectId, startedAt: new Date(), peakValue: 9 })))
    .returning()
  const notices = await db.postgres
    .insert(schema.alertNotice)
    .values(
      incidents.map(({ id }) => ({
        incidentId: id,
        event: 'firing' as const,
        notice: {
          event: 'firing' as const,
          test: false,
          project: { slug: 'shop', name: 'Shop' },
          rule: { name: 'Failing', routeId: null, route: null, ...condition },
          incident: { start: Date.now(), end: null, peak: 9 },
          deploys: [],
          errors: [],
        },
      })),
    )
    .returning()
  await db.postgres.insert(schema.delivery).values(
    notices.map(({ id }, n) => ({
      alertNoticeId: id,
      destinationId: (n < 100 ? silent : fine)!.id,
      nextAttemptAt: new Date(),
    })),
  )

  const running = deliverNotifications.run(testContext(db))
  await arrived.promise
  answer.resolve()
  await running
  expect(await db.postgres.$count(schema.delivery)).toBe(101)
  const deliveries = await db.postgres.query.delivery.findMany({ columns: { status: true, attempts: true } })
  expect(new Set(deliveries.map(({ status, attempts }) => `${status} ${attempts}`))).toEqual(
    new Set(['sent 1']),
  )
  await receiver.stop(true)
}, 10_000)

test('an email service that answers with text the database refuses still ends the message with a reason', async () => {
  const service = Bun.serve({
    port: 0,
    fetch: () => Response.json({ message: 'No such sender\0' }, { status: 400 }),
  })
  await db.settings.save(EmailSetting, {
    provider: 'custom',
    url: service.url.href,
    headers: [],
    body: '{"to":"{{to}}"}',
    from: 'alerts@example.com',
  })
  const { id: organizationId } = await createTestOrganization(db.postgres, 'Refused')
  const [email] = await db.postgres
    .insert(schema.destination)
    .values({ organizationId, kind: 'email', name: 'Ann', target: 'ann@example.com' })
    .returning()
  const reached = { month: '2026-12', percent: 80 as const, limitBytes: 1_000_000 }
  await db.postgres
    .insert(schema.usageLimit)
    .values({ organizationId, limitBytes: 1_000_000, percents: [80] })
  const [notice] = await db.postgres
    .insert(schema.usageNotice)
    .values({
      organizationId,
      ...reached,
      notice: {
        event: 'usage',
        test: false,
        organization: { id: organizationId, name: 'Refused' },
        ...reached,
        usedBytes: 800_000,
        estimatedBytes: null,
      },
    })
    .returning()
  const [message] = await db.postgres
    .insert(schema.delivery)
    // The last attempt that a message gets
    .values({ usageNoticeId: notice!.id, destinationId: email!.id, attempts: 29, nextAttemptAt: new Date() })
    .returning()

  await deliverNotifications.run(testContext(db, { log: { ...testContext(db).log, warn: () => {} } }))
  const ended = await db.postgres.query.delivery.findFirst({ where: { id: message!.id } })
  expect(ended).toMatchObject({
    status: 'failed',
    lastError: 'The email service answered HTTP 400. (No such sender\ufffd)',
  })
  await service.stop(true)
})

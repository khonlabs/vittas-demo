import { afterAll, beforeAll, expect, test } from 'bun:test'
import { EmailSetting, type TrafficCondition } from '@vittas/contracts'
import { createProject, schema } from '@vittas/postgres'
import { createTestDatabases, createTestOrganization } from '@vittas/testing'
import { testContext } from '../test-context'
import { deliverNotifications } from './deliver-notifications'

let db: Awaited<ReturnType<typeof createTestDatabases>>
beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

const CONDITION: TrafficCondition = {
  metric: 'errorRate',
  environment: null,
  routeId: null,
  threshold: 5,
  windowMinutes: 15,
}

/** A project in an organization of its own, which sends to these addresses */
async function createSender(name: string, targets: string[]) {
  const { id: organizationId } = await createTestOrganization(db.postgres, name)
  const { id: projectId } = (await createProject(db.postgres, { organizationId, name })).project
  const destinations = await db.postgres
    .insert(schema.destination)
    .values(targets.map((target) => ({ organizationId, kind: 'webhook' as const, name: '#backend', target })))
    .returning()
  return { projectId, organizationId, destinationIds: destinations.map(({ id }) => id) }
}

/** Queues a message for each of the destinations. All are of different rules, because those of one would wait for each other. */
async function queueMessages(
  { projectId, organizationId }: { projectId: string; organizationId: string },
  destinationIds: string[],
) {
  const rules = await db.postgres
    .insert(schema.alertRule)
    .values(destinationIds.map(() => ({ organizationId, name: 'Failing', condition: CONDITION })))
    .returning()
  const incidents = await db.postgres
    .insert(schema.alertIncident)
    .values(rules.map(({ id }) => ({ ruleId: id, projectId, startedAt: new Date(), peakValue: 9 })))
    .returning()
  const notices = await db.postgres
    .insert(schema.alertNotice)
    .values(
      incidents.map(({ id, ruleId }) => ({
        ruleId,
        projectId,
        incidentId: id,
        event: 'firing' as const,
        notice: {
          event: 'firing' as const,
          test: false,
          project: { slug: 'shop', name: 'Shop' },
          rule: { name: 'Failing', route: null, condition: CONDITION },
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
      destinationId: destinationIds[n]!,
      nextAttemptAt: new Date(),
    })),
  )
}

/** Answers at once, except at `/silent`, where it waits until `endSilence` */
function createReceiver() {
  const arrived = Promise.withResolvers<void>()
  const silence = Promise.withResolvers<void>()
  const server = Bun.serve({
    port: 0,
    async fetch({ url }) {
      if (new URL(url).pathname === '/silent') await silence.promise
      else arrived.resolve()
      return new Response('ok')
    },
  })
  return {
    silent: `${server.url}silent`,
    fine: `${server.url}fine`,
    arrived: arrived.promise,
    endSilence: silence.resolve,
    [Symbol.asyncDispose]: () => server.stop(true),
  }
}

/** Every message arrives with its first try, and the one to the other place does while the silent ones still wait */
async function expectRoomFor(receiver: ReturnType<typeof createReceiver>) {
  const running = deliverNotifications.run(testContext(db))
  await receiver.arrived
  receiver.endSilence()
  await running
  const deliveries = await db.postgres.query.delivery.findMany({ columns: { status: true, attempts: true } })
  expect(new Set(deliveries.map(({ status, attempts }) => `${status} ${attempts}`))).toEqual(
    new Set(['sent 1']),
  )
}

test('a place that does not answer leaves room for messages to other places', async () => {
  await using receiver = createReceiver()
  const sender = await createSender('Shop', [receiver.silent, receiver.fine])
  const [silent, fine] = sender.destinationIds
  await queueMessages(sender, [...Array.from({ length: 100 }, () => silent!), fine!])
  await expectRoomFor(receiver)
}, 10_000)

test('an organization with many places that do not answer leaves room for the messages of another one', async () => {
  await using receiver = createReceiver()
  const busy = await createSender(
    'Busy',
    Array.from({ length: 60 }, (_, n) => `${receiver.silent}?${n}`),
  )
  await queueMessages(busy, busy.destinationIds)
  const other = await createSender('Other', [receiver.fine])
  await queueMessages(other, other.destinationIds)
  await expectRoomFor(receiver)
}, 10_000)

test('thousands of messages that wait for one place do not hold up a message to another one', async () => {
  await using receiver = createReceiver()
  const sender = await createSender('Large', [receiver.silent, receiver.fine])
  const [silent, fine] = sender.destinationIds
  await queueMessages(sender, [...Array.from({ length: 3000 }, () => silent!), fine!])
  const stopping = new AbortController()
  const running = deliverNotifications.run(testContext(db, { signal: stopping.signal }))
  await receiver.arrived
  stopping.abort()
  receiver.endSilence()
  await running
  await db.postgres.delete(schema.delivery)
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

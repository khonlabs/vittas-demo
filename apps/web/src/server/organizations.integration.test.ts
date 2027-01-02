import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import { type AlertInput, DEFAULT_SAMPLING_POLICY, type OrganizationRole } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { createTestDatabases } from '@vittas/testing'
import { eq } from 'drizzle-orm'
import type { App } from './app'
import { sampleNotice } from './sample-message'
import { createTestApp } from './test-app'

/* Creates an organization, invites people, lets them join and manage each other, while outsiders see nothing. */

const PASSWORD = 'correct-horse-battery'
const OWNER = { name: 'Tak', email: 'tak@example.com', password: PASSWORD }

const ALERT: AlertInput = {
  name: 'Slow requests',
  condition: { metric: 'p95', environment: null, routeId: null, threshold: 500, windowMinutes: 15 },
  allProjects: true,
  destinations: [],
}
const WEBHOOK = {
  kind: 'webhook',
  name: '#backend',
  target: 'https://hooks.example.com/services/secret',
} as const
const OTHER_WEBHOOK = { ...WEBHOOK, target: `${WEBHOOK.target}/other` }
const AI = { provider: 'anthropic', model: 'any', apiKey: 'any', baseUrl: '' } as const

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App

/** One person with the web app open, remembering their own cookies. */
function visitor() {
  let cookie = ''
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await app.fetch(
      new Request(`http://localhost/api${path}`, {
        method,
        headers: { 'content-type': 'application/json', cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
    const received = response.headers.getSetCookie().map((value) => value.split(';')[0]!)
    if (received.length > 0) cookie = received.join('; ')
    return response
  }
  return {
    post: (path: string, body: unknown) => send('POST', path, body),
    signIn: (email: string, password = PASSWORD) => send('POST', '/auth/sign-in/email', { email, password }),
    api: () => treaty(app, { headers: { cookie }, parseDate: false }).api,
    user: async () =>
      (await treaty(app, { headers: { cookie }, parseDate: false }).api.session.get()).data?.user,
  }
}

const owner = visitor()
const mali = visitor()
/** In a different organization than the first two. */
const stranger = visitor()
/** The installation's first organization. */
let backend: string

const at = (who: ReturnType<typeof visitor>, organization = backend) =>
  who.api().organizations({ organization })
const add = async (email: string, role: OrganizationRole = 'member') =>
  (await at(owner).invitations.post({ email, role })).data!
const memberId = async (email: string) =>
  (await at(owner).members.get()).data!.find((member) => member.email === email)!.id
const setRole = async (who: ReturnType<typeof visitor>, email: string, role: OrganizationRole) =>
  at(who)
    .members({ member: await memberId(email) })
    .patch({ role })
const accept = (who: ReturnType<typeof visitor>, token: string, name: string) =>
  who.post(`/invitations/${token}/accept`, { name, password: PASSWORD })

beforeAll(async () => {
  db = await createTestDatabases()
  app = createTestApp(db)
  expect((await owner.post('/sign-up', OWNER)).status).toBe(200)
  await owner.api().organizations.post({ name: 'Backend' })
  backend = (await owner.api().organizations.get()).data![0]!.id
})
afterAll(() => db.drop())

describe('invitations', () => {
  test('adding an email gives a link, and a friend who opens it and picks a name and password is in', async () => {
    const { token } = await add('Mali@Example.com')
    expect((await mali.api().invitations({ token }).get()).data).toEqual({
      email: 'mali@example.com',
      role: 'member',
      invitedBy: 'Tak',
      organization: { id: backend, name: 'Backend' },
      hasAccount: false,
    })
    expect((await accept(mali, token, 'Mali')).status).toBe(200)
    expect(await mali.user()).toMatchObject({ name: 'Mali', email: 'mali@example.com', isOperator: false })
    expect((await mali.api().organizations.get()).data).toEqual([
      { id: backend, name: 'Backend', role: 'member', alertEmails: true },
    ])
    expect((await at(owner).invitations.get()).data).toEqual([])
  })

  test('the same link can be copied again from the pending list, although the database has no link', async () => {
    const { token } = await add('nok@example.com')
    expect((await at(owner).invitations.get()).data).toMatchObject([{ email: 'nok@example.com', token }])
    expect(JSON.stringify(await db.postgres.select().from(schema.invitation))).not.toContain(token)
  })

  test('one link creates one account even when clicked twice at once, and an edited link does not work', async () => {
    const { token } = await add('nok@example.com')
    const forged = `${token.slice(0, -4)}AAAA`
    for (const invalid of [forged, 'nope'])
      expect((await mali.api().invitations({ token: invalid }).get()).status).toBe(410)
    const statuses = await Promise.all([1, 2].map(async () => (await accept(visitor(), token, 'Nok')).status))
    expect(statuses.toSorted((a, b) => a - b)).toEqual([200, 410])
    expect((await mali.api().invitations({ token }).get()).status).toBe(410)
  })

  test('inviting the same email again keeps the link and changes the role, and a revoked link stops working', async () => {
    const [first, second] = [await add('ploy@example.com'), await add('ploy@example.com', 'admin')]
    expect(second.token).toBe(first.token)
    const { data: pending } = await at(owner).invitations.get()
    expect(pending).toMatchObject([{ email: 'ploy@example.com', role: 'admin' }])
    expect((await at(owner).invitations({ invitation: first.id }).delete()).status).toBe(204)
    expect((await mali.api().invitations({ token: first.token }).get()).status).toBe(410)
  })

  test('an expired invitation does not work, and someone already in the organization cannot be invited', async () => {
    const { token } = await add('late@example.com')
    await db.postgres
      .update(schema.invitation)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.invitation.email, 'late@example.com'))
    const late = await accept(visitor(), token, 'Late')
    expect([late.status, await late.json()]).toMatchObject([410, { detail: expect.any(String) }])
    expect((await at(owner).invitations.post({ email: 'MALI@example.com', role: 'member' })).status).toBe(409)
  })

  test('someone with an account joins a second organization with it, and cannot use a link made for someone else', async () => {
    const { data: created } = await owner.api().organizations.post({ name: 'Side project' })
    const side = at(owner, created!.id)
    const { data: invited } = await side.invitations.post({ email: 'mali@example.com', role: 'member' })
    const link = (who: typeof mali) => who.api().invitations({ token: invited!.token })
    expect((await link(visitor()).get()).data).toMatchObject({ hasAccount: true })

    expect((await accept(visitor(), invited!.token, 'Fake')).status).toBe(409)
    expect((await link(owner).join.post()).status).toBe(403)
    expect((await link(mali).join.post()).status).toBe(204)
    expect((await mali.api().organizations.get()).data?.map(({ name }) => name)).toEqual([
      'Backend',
      'Side project',
    ])
    expect((await side.delete()).status).toBe(204)
    expect((await mali.api().organizations.get()).data).toHaveLength(1)
  })
})

describe('outsiders', () => {
  test('cannot see or touch anything in another organization, even if they know the project name', async () => {
    const { token } = await add('stranger@example.com')
    await accept(stranger, token, 'Stranger')
    const { data: own } = await stranger.api().organizations.post({ name: 'Elsewhere' })
    await at(owner)
      .members({ member: await memberId('stranger@example.com') })
      .delete()

    await at(owner).projects.post({ name: 'Secret' })
    await at(stranger, own!.id).projects.post({ name: 'Mine' })
    expect((await stranger.api().projects.get()).data?.map(({ slug }) => slug)).toEqual(['mine'])
    const { data: summaries } = await at(stranger, own!.id).summaries.get({ query: {} })
    expect(summaries?.map(({ slug }) => slug)).toEqual(['mine'])

    const secret = stranger.api().projects({ project: 'secret' })
    const backendAs = at(stranger)
    const refused = await Promise.all([
      secret.activity.get(),
      secret.connection.get(),
      secret.overview.get({ query: {} }),
      secret.errors.get({ query: {} }),
      secret.issues.get({ query: {} }),
      secret.deploys.get({ query: {} }),
      secret.sampling.get(),
      secret.alerts.get(),
      secret['api-keys'].post({ name: 'x' }),
      secret.patch({ name: 'x', slug: 'x' }),
      secret.delete(),
      secret.move.post({ organizationId: own!.id }),
      backendAs.members.get(),
      backendAs.invitations.get(),
      backendAs.invitations.post({ email: 'x@example.com', role: 'owner' }),
      backendAs.projects.post({ name: 'x' }),
      backendAs['sample-project'].post(),
      backendAs.summaries.get({ query: {} }),
      backendAs.ai.get(),
      backendAs.ai.put(AI),
      backendAs.ai.delete(),
      backendAs.destinations.get(),
      backendAs.destinations.post(WEBHOOK),
      backendAs.membership.patch({ alertEmails: false }),
      backendAs.patch({ name: 'x' }),
      backendAs.delete(),
    ])
    expect(refused.map(({ status }) => status)).toEqual(refused.map(() => 404))
    expect((await owner.api().projects({ project: 'secret' }).delete()).status).toBe(204)
  })

  test('cannot take over the links of another organization by taking a slug that it had before', async () => {
    const { data: own } = await stranger.api().organizations.post({ name: 'Copycats' })
    await at(owner).projects.post({ name: 'Bakery' })
    await owner.api().projects({ project: 'bakery' }).patch({ name: 'Bakery', slug: 'cakes' })
    await at(stranger, own!.id).projects.post({ name: 'Trap' })
    const taken = await stranger.api().projects({ project: 'trap' }).patch({ name: 'Trap', slug: 'bakery' })
    expect(taken.status).toBe(204)

    const { data: settings } = await owner.api().projects({ project: 'bakery' }).connection.get()
    const { data: same } = await owner.api().projects({ project: 'cakes' }).connection.get()
    expect(settings).toEqual(same!)
    expect((await stranger.api().projects({ project: 'cakes' }).activity.get()).status).toBe(404)
    expect((await stranger.api().projects({ project: 'bakery' }).delete()).status).toBe(204)
    expect((await stranger.api().projects({ project: 'bakery' }).activity.get()).status).toBe(404)
    expect((await owner.api().projects({ project: 'cakes' }).delete()).status).toBe(204)
    expect((await at(stranger, own!.id).delete()).status).toBe(204)
  })

  test('the operator cannot see an organization they are not in either', async () => {
    expect(await owner.user()).toMatchObject({ isOperator: true })
    expect((await owner.api().projects({ project: 'mine' }).connection.get()).status).toBe(404)
    expect((await owner.api().projects.get()).data).toEqual([])
  })

  test("an owner cannot reset a member's password, because it also opens other organizations", async () => {
    const { data: own } = await stranger.api().organizations.get()
    expect(own).toMatchObject([{ name: 'Elsewhere', role: 'owner' }])
    const mali = stranger.api().users({ user: await memberId('mali@example.com') })
    const reset = await mali['password-reset'].post()
    expect(reset.status).toBe(403)
  })
})

describe('roles', () => {
  test('a member sees the data of every project, but cannot change anything in it', async () => {
    await at(owner).projects.post({ name: 'Shop' })
    const { data: webhook } = await at(owner).destinations.post(WEBHOOK)
    const rule = { ...ALERT, destinations: [webhook!.id] }
    expect((await owner.api().projects({ project: 'shop' }).alerts.post(rule)).status).toBe(204)
    const shop = mali.api().projects({ project: 'shop' })
    const seen = await Promise.all([
      mali.api().projects.get(),
      at(mali).summaries.get({ query: {} }),
      shop.activity.get(),
      shop.overview.get({ query: {} }),
      shop.requests.get({ query: {} }),
      shop.errors.get({ query: {} }),
      shop.issues.get({ query: {} }),
      shop.deploys.get({ query: {} }),
    ])
    expect(seen.map(({ status }) => status)).toEqual(seen.map(() => 200))
    // Whoever has the URL could post to the webhook
    const { data: rules } = await shop.alerts.get()
    expect(rules).toMatchObject([{ name: ALERT.name, destinations: [{ name: '#backend' }] }])
    expect(JSON.stringify(rules)).not.toContain('secret')

    const [issue, alert, key] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
    const refused = await Promise.all([
      shop.patch({ name: 'x', slug: 'x' }),
      shop.delete(),
      shop.move.post({ organizationId: backend }),
      shop['api-keys'].post({ name: 'x' }),
      shop['api-keys']({ key }).delete(),
      shop.sampling.put(DEFAULT_SAMPLING_POLICY),
      shop['health-checks'].put({ paths: [] }),
      shop.errors({ fingerprint: 'any' }).patch({ status: 'resolved' }),
      shop.issues({ issue }).patch({ status: 'resolved' }),
      shop.issues({ issue }).explanation.post(),
      shop.chats({ kind: 'issue' })({ id: issue }).post({ question: 'Why?' }),
      shop.chats({ kind: 'issue' })({ id: issue }).delete(),
      shop.alerts.post(rule),
      shop.alerts({ alert }).put(rule),
      shop.alerts({ alert }).patch({ enabled: false }),
      shop.alerts({ alert }).delete(),
    ])
    expect(refused.map(({ status }) => status)).toEqual(refused.map(() => 403))
  })

  test('a member sees who is in the organization, but cannot change it, its people or its projects', async () => {
    const [member, destination] = [await memberId(OWNER.email), crypto.randomUUID()]
    expect((await at(mali).members.get()).data?.map(({ name }) => name)).toEqual(['Tak', 'Mali', 'Nok'])
    const refused = await Promise.all([
      at(mali).patch({ name: 'x' }),
      at(mali).delete(),
      at(mali).members({ member }).patch({ role: 'member' }),
      at(mali).members({ member }).delete(),
      at(mali).invitations.post({ email: 'x@example.com', role: 'member' }),
      at(mali).invitations({ invitation: crypto.randomUUID() }).delete(),
      at(mali).projects.post({ name: 'x' }),
      at(mali)['sample-project'].post(),
      at(mali).ai.put(AI),
      at(mali).ai.delete(),
      at(mali).destinations.post(WEBHOOK),
      at(mali).destinations.test.post(WEBHOOK),
      at(mali).destinations({ destination }).put(WEBHOOK),
      at(mali).destinations({ destination }).test.post(),
      at(mali).destinations({ destination }).delete(),
    ])
    expect(refused.map(({ status }) => status)).toEqual(refused.map(() => 403))
    expect((await at(visitor()).members.get()).status).toBe(401)
  })

  test('a member does not see what is only there to be changed: API keys, sampling, health checks, invitations, destinations and AI', async () => {
    const shop = mali.api().projects({ project: 'shop' })
    const refused = await Promise.all([
      shop.connection.get(),
      shop.sampling.get(),
      shop['health-checks'].get(),
      at(mali).invitations.get(),
      at(mali).destinations.get(),
      at(mali).ai.get(),
    ])
    expect(refused.map(({ status }) => status)).toEqual(refused.map(() => 403))
  })

  test('everyone turns the alert emails of an organization off for themselves, whatever their role is', async () => {
    expect((await at(mali).membership.patch({ alertEmails: false })).status).toBe(204)
    expect((await mali.api().organizations.get()).data).toMatchObject([{ id: backend, alertEmails: false }])
    expect((await owner.api().organizations.get()).data).toMatchObject([{ id: backend, alertEmails: true }])
    const { data } = await at(owner).destinations.get()
    expect(data!.people).toEqual({ total: 3, reached: 2 })
    expect((await at(visitor()).membership.patch({ alertEmails: false })).status).toBe(401)
  })

  test('an admin manages projects, settings and people, but cannot delete the organization', async () => {
    await setRole(owner, 'mali@example.com', 'admin')
    const shop = mali.api().projects({ project: 'shop' })
    expect((await shop.patch({ name: 'New shop', slug: 'shop' })).status).toBe(204)
    expect((await shop['api-keys'].post({ name: 'production' })).status).toBe(200)
    expect((await shop.delete()).status).toBe(204)
    expect((await at(mali).patch({ name: 'Backend' })).status).toBe(204)
    expect((await at(mali).ai.get()).status).toBe(200)

    const { data: invited } = await at(mali).invitations.post({ email: 'ploy@example.com', role: 'admin' })
    expect((await at(mali).invitations.get()).data).toMatchObject([{ email: 'ploy@example.com' }])
    expect((await at(mali).invitations({ invitation: invited!.id }).delete()).status).toBe(204)
    expect((await setRole(mali, 'nok@example.com', 'admin')).status).toBe(204)
    expect((await setRole(mali, 'nok@example.com', 'member')).status).toBe(204)

    expect((await at(mali).delete()).status).toBe(403)
  })

  test('an organization can only be deleted once all of its projects are, and it keeps everything until then', async () => {
    const { data: created } = await owner.api().organizations.post({ name: 'Old team' })
    const old = at(owner, created!.id)
    const { data: project } = await old.projects.post({ name: 'Old shop' })
    const { data: sample } = await old['sample-project'].post()
    const slugs = async () =>
      (await owner.api().projects.get())
        .data!.filter(({ organizationId }) => organizationId === created!.id)
        .map(({ slug }) => slug)

    for (const slug of [project!.slug, sample!.slug]) {
      const refused = await old.delete()
      expect(refused.status).toBe(409)
      expect(refused.error?.value).toMatchObject({ detail: expect.stringContaining('still has projects') })
      expect(await slugs()).toContain(slug)
      expect((await owner.api().projects({ project: slug }).delete()).status).toBe(204)
    }
    expect((await old.delete()).status).toBe(204)
    expect((await owner.api().organizations.get()).data?.map(({ name }) => name)).not.toContain('Old team')
  })

  test('a project moves to another organization with its keys, and people of the old one lose it', async () => {
    const { data: created } = await owner.api().organizations.post({ name: 'New team' })
    const to = created!.id
    await at(owner).projects.post({ name: 'Billing' })
    const billing = (who: ReturnType<typeof visitor>) => who.api().projects({ project: 'billing' })
    const keys = async () => (await billing(owner).connection.get()).data!.apiKeys
    const before = await keys()
    expect((await billing(mali).activity.get()).status).toBe(200)

    // Mali is an admin here, but the new organization is not theirs
    expect((await billing(mali).move.post({ organizationId: to })).status).toBe(404)
    expect((await billing(owner).move.post({ organizationId: to })).status).toBe(204)
    expect((await billing(mali).activity.get()).status).toBe(404)
    expect(await keys()).toEqual(before)
    const { data: projects } = await owner.api().projects.get()
    expect(projects?.find(({ slug }) => slug === 'billing')).toMatchObject({ organizationId: to })

    // A member of the new organization can see it, but neither take it away nor put another one there
    const { data: invited } = await at(owner, to).invitations.post({
      email: 'mali@example.com',
      role: 'member',
    })
    await mali.api().invitations({ token: invited!.token }).join.post()
    expect((await billing(mali).activity.get()).status).toBe(200)
    expect((await billing(mali).move.post({ organizationId: backend })).status).toBe(403)
    await at(mali).projects.post({ name: 'Search' })
    const search = mali.api().projects({ project: 'search' })
    expect((await search.move.post({ organizationId: to })).status).toBe(403)

    expect((await search.delete()).status).toBe(204)
    expect((await billing(owner).delete()).status).toBe(204)
    expect((await at(owner, to).delete()).status).toBe(204)
  })

  test('alert rules of a moved project send to everyone in the new organization, and the old team hears nothing more', async () => {
    const { data: created } = await owner.api().organizations.post({ name: 'New team' })
    const { data: webhook } = await at(owner).destinations.post(OTHER_WEBHOOK)
    const { data: billing } = await at(owner).projects.post({ name: 'Billing' })
    const { alerts, move } = owner.api().projects({ project: billing!.slug })
    const rule = { ...ALERT, destinations: [webhook!.id] }
    await alerts.post({ ...rule, name: 'Everywhere' })
    await alerts.post({ ...rule, name: 'Slow billing', allProjects: false })
    // Both are firing, and their messages are still on the way
    const { id: projectId } = (await db.postgres.query.project.findFirst({ where: { slug: billing!.slug } }))!
    for (const { id: ruleId } of (await alerts.get()).data!) {
      const [incident] = await db.postgres
        .insert(schema.alertIncident)
        .values({ ruleId, projectId, startedAt: new Date(), peakValue: 900 })
        .returning()
      const [notice] = await db.postgres
        .insert(schema.alertNotice)
        .values({
          ruleId,
          projectId,
          incidentId: incident!.id,
          event: 'firing',
          notice: sampleNotice(),
        })
        .returning()
      await db.postgres
        .insert(schema.delivery)
        .values({ alertNoticeId: notice!.id, destinationId: webhook!.id })
    }

    expect((await move.post({ organizationId: created!.id })).status).toBe(204)
    expect((await alerts.get()).data).toMatchObject([
      {
        name: 'Slow billing',
        firing: false,
        destinations: [{ kind: 'everyone', name: 'Everyone in New team' }],
      },
    ])
    expect(await db.postgres.$count(schema.delivery)).toBe(0)
    expect((await at(owner).destinations.get()).data!.destinations).toContainEqual(
      expect.objectContaining({ id: webhook!.id, rules: [expect.objectContaining({ name: 'Everywhere' })] }),
    )

    expect((await owner.api().projects({ project: billing!.slug }).delete()).status).toBe(204)
    expect((await at(owner, created!.id).delete()).status).toBe(204)
    await db.postgres.delete(schema.alertRule)
    await at(owner).destinations({ destination: webhook!.id }).delete()
  })

  test('moving a project to where it already is changes nothing about its rules', async () => {
    const { data: webhook } = await at(owner).destinations.post(OTHER_WEBHOOK)
    const { data: shop } = await at(owner).projects.post({ name: 'Shop' })
    const project = owner.api().projects({ project: shop!.slug })
    await project.alerts.post({ ...ALERT, allProjects: false, destinations: [webhook!.id] })
    expect((await project.move.post({ organizationId: backend })).status).toBe(204)
    expect((await project.alerts.get()).data).toMatchObject([{ destinations: [{ id: webhook!.id }] }])
    expect((await project.delete()).status).toBe(204)
    expect((await at(owner).destinations({ destination: webhook!.id }).delete()).status).toBe(204)
  })

  test('what is added to an organization while it is deleted is refused', async () => {
    for (let round = 0; round < 10; round++) {
      const { data: gone } = await owner.api().organizations.post({ name: 'Gone' })
      const { projects, invitations, delete: remove } = at(owner, gone!.id)
      const [project, invitation] = await Promise.all([
        projects.post({ name: 'Late' }),
        invitations.post({ email: 'late@example.com', role: 'member' }),
        remove(),
      ])
      expect([200, 404]).toContain(project.status)
      expect([200, 404]).toContain(invitation.status)
      if (project.data) await owner.api().projects({ project: project.data.slug }).delete()
    }
  })

  test('sample data stays where it is, because each organization can create its own', async () => {
    const { data: created } = await owner.api().organizations.post({ name: 'New team' })
    const { data: sample } = await at(owner)['sample-project'].post()
    const project = owner.api().projects({ project: sample!.slug })
    expect((await project.move.post({ organizationId: created!.id })).status).toBe(409)
    expect((await project.delete()).status).toBe(204)
    expect((await at(owner, created!.id).delete()).status).toBe(204)
  })

  test('an admin cannot make, change, remove or invite an owner', async () => {
    const tak = at(mali).members({ member: await memberId(OWNER.email) })
    const statuses = [
      (await setRole(mali, 'mali@example.com', 'owner')).status,
      (await tak.patch({ role: 'member' })).status,
      (await tak.delete()).status,
      (await at(mali).invitations.post({ email: 'x@example.com', role: 'owner' })).status,
    ]
    expect(statuses).toEqual(statuses.map(() => 403))
  })

  test('the link of an invited owner never reaches an admin, not even one they copied before the role changed', async () => {
    const { data: copied } = await at(mali).invitations.post({ email: 'ploy@example.com', role: 'member' })
    const { id, token } = await add('ploy@example.com', 'owner')
    expect(token).not.toBe(copied!.token)
    expect((await visitor().api().invitations({ token: copied!.token }).get()).status).toBe(410)

    expect((await at(mali).invitations.get()).data).toEqual([])
    expect((await at(mali).invitations.post({ email: 'ploy@example.com', role: 'member' })).status).toBe(403)
    expect((await at(mali).invitations({ invitation: id }).delete()).status).toBe(404)
    expect((await visitor().api().invitations({ token }).get()).data).toMatchObject({ role: 'owner' })
    expect((await at(owner).invitations({ invitation: id }).delete()).status).toBe(204)
  })

  test('two clicks on the sample data at once create one set', async () => {
    const [one, two] = await Promise.all([1, 2].map(() => at(mali)['sample-project'].post()))
    const samples = (await owner.api().projects.get()).data!
    expect(samples).toMatchObject([{ sample: 'preparing' }])
    expect([one!.data!.slug, two!.data!.slug]).toContain(samples[0]!.slug)
    expect((await mali.api().projects({ project: samples[0]!.slug }).delete()).status).toBe(204)
  })

  test('an organization always keeps at least one owner, even when two demote each other at once', async () => {
    const [tak, malee] = [await memberId(OWNER.email), await memberId('mali@example.com')]
    expect((await setRole(owner, OWNER.email, 'member')).status).toBe(409)
    expect((await at(owner).members({ member: tak }).delete()).status).toBe(409)

    expect((await setRole(owner, 'mali@example.com', 'owner')).status).toBe(204)
    const replies = await Promise.all([
      at(owner).members({ member: malee }).patch({ role: 'member' }),
      at(mali).members({ member: tak }).patch({ role: 'member' }),
    ])
    expect(replies.filter(({ status }) => status === 204)).toHaveLength(1)
    const { data: members } = await at(owner).members.get()
    expect(members?.filter(({ role }) => role === 'owner')).toHaveLength(1)

    // Restore the roles for the next test
    const { organizationMember } = schema
    await db.postgres
      .update(organizationMember)
      .set({ role: 'owner' })
      .where(eq(organizationMember.userId, tak))
    await db.postgres
      .update(organizationMember)
      .set({ role: 'member' })
      .where(eq(organizationMember.userId, malee))
  })

  test('a removed member loses the organization right away, but keeps the account and can be invited back', async () => {
    const nok = visitor()
    await nok.signIn('nok@example.com')
    expect((await at(nok).members.get()).status).toBe(200)
    const remove = at(owner).members({ member: await memberId('nok@example.com') })
    expect((await remove.delete()).status).toBe(204)
    expect((await at(nok).members.get()).status).toBe(404)
    expect((await nok.api().organizations.get()).data).toEqual([])

    const { token } = await add('nok@example.com')
    expect((await nok.api().invitations({ token }).join.post()).status).toBe(204)
    expect((await at(nok).members.get()).status).toBe(200)
  })

  test('a member can leave the organization', async () => {
    const nok = visitor()
    await nok.signIn('nok@example.com')
    const { id } = (await nok.user())!
    expect((await at(nok).members({ member: id }).delete()).status).toBe(204)
    expect((await nok.api().organizations.get()).data).toEqual([])
  })
})

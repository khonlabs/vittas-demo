import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import { schema } from '@vittas/postgres'
import { createTestDatabases } from '@vittas/testing'
import { sql } from 'drizzle-orm'
import type { App } from './app'
import { CLIENT_ADDRESS_HEADER } from './client-address'
import { cookieOf, createTestApp } from './test-app'

/* What people do with their own account, and what someone else could do with it. */

const DAY = 24 * 60 * 60_000
const PASSWORD = 'correct-horse-battery'
const NEW_PASSWORD = 'another-long-password'
const OWNER = { name: 'Tak', email: 'tak@example.com', password: PASSWORD }
const MALI = { name: 'Mali', email: 'mali@example.com', password: PASSWORD }

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App

const as = (cookie: string) => treaty(app, { headers: { cookie }, parseDate: false }).api
const post = async (path: string, body: object, headers = {}) =>
  app.fetch(
    new Request(`http://localhost/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
  )
const signUp = async (account: typeof OWNER) => cookieOf(await post('/sign-up', account))
const signIn = async (email: string, password = PASSWORD) =>
  (await post('/auth/sign-in/email', { email, password })).status

let owner: string
let mali: string

beforeAll(async () => {
  db = await createTestDatabases()
})
beforeEach(async () => {
  await db.postgres.delete(schema.user)
  app = createTestApp(db)
  owner = await signUp(OWNER)
  mali = await signUp(MALI)
})
afterAll(() => db.drop())

/** The operator can make a link for anyone, so it stands in for the one that someone gets by email. */
const linkForMali = async () => {
  const { id } = (await as(mali).session.get()).data!.user!
  return (await as(owner).users({ user: id })['password-reset'].post()).data!.token
}
const statusOfLink = async (token: string) => (await as('')['password-resets']({ token }).get()).status

test('whoever finds an open browser cannot move the account to their own email', async () => {
  const intruder = { name: 'Mali', email: 'intruder@example.com' }
  const profile = as(mali).account
  expect((await profile.patch(intruder)).status).toBe(400)
  expect((await profile.patch({ ...intruder, currentPassword: 'a guess' })).status).toBe(400)
  expect((await profile.patch({ ...intruder, email: 'MALI@example.com' })).status).toBe(204)
  expect(await signIn(MALI.email)).toBe(200)

  const moved = { name: 'Mali', email: 'Mali@New.example.com', currentPassword: PASSWORD }
  expect((await profile.patch(moved)).status).toBe(204)
  expect(await signIn('mali@new.example.com')).toBe(200)
  expect((await profile.patch({ ...moved, email: OWNER.email })).status).toBe(409)
})

test('a link to reset the password stops working when the email or the password changes, but not with the name', async () => {
  const beforeName = await linkForMali()
  await as(mali).account.patch({ name: 'M', email: MALI.email })
  expect(await statusOfLink(beforeName)).toBe(200)
  await as(mali).account.patch({ name: 'M', email: 'new@example.com', currentPassword: PASSWORD })
  expect(await statusOfLink(beforeName)).toBe(410)

  const beforePassword = await linkForMali()
  const passwords = { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }
  expect((await as(mali).account.password.post(passwords)).status).toBe(204)
  expect(await statusOfLink(beforePassword)).toBe(410)
})

test('when people take the same email at once, one gets it and the others hear why not', async () => {
  const people = await Promise.all(
    ['a', 'b', 'c', 'd'].map((name) => signUp({ ...MALI, email: `${name}@example.com` })),
  )
  const profile = { name: 'Same', email: 'same@example.com', currentPassword: PASSWORD }
  const answers = await Promise.all(people.map((cookie) => as(cookie).account.patch(profile)))
  expect(answers.map(({ status }) => status).toSorted((a, b) => a - b)).toEqual([204, 409, 409, 409])
})

test('after a password change this device stays signed in, and other devices have to sign in again', async () => {
  // Late enough that this visit also makes the session longer
  await db.postgres.update(schema.session).set({ expiresAt: new Date(Date.now() + DAY) })
  const change = as(mali).account.password
  const wrong = await change.post({ currentPassword: 'a guess', newPassword: NEW_PASSWORD })
  expect(wrong.error).toMatchObject({ status: 400, value: { detail: 'Your current password is wrong.' } })
  const { response } = await change.post({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
  expect((await as(cookieOf(response!)).session.get()).data?.user?.name).toBe('Mali')
  expect((await as(mali).session.get()).data?.user).toBeNull()
})

test('a reset link works once, replaces the previous link and signs out every device', async () => {
  const [old, token] = [await linkForMali(), await linkForMali()]
  expect(JSON.stringify(await db.postgres.select().from(schema.verification))).not.toContain(token)
  expect(await statusOfLink(old)).toBe(410)
  expect((await as('')['password-resets']({ token }).get()).data).toMatchObject({ name: 'Mali' })

  const reset = (password: string) => post(`/password-resets/${token}`, { password })
  expect((await reset('short')).status).toBe(422)
  const phone = cookieOf(await reset(NEW_PASSWORD))
  expect((await as(phone).session.get()).data?.user?.name).toBe('Mali')
  expect((await as(mali).session.get()).data?.user).toBeNull()
  expect((await reset(NEW_PASSWORD)).status).toBe(410)
})

test('the password cannot be guessed from an open browser', async () => {
  const guesses = await Promise.all(
    Array.from({ length: 25 }, () =>
      as(mali).account.password.post({ currentPassword: 'a guess', newPassword: PASSWORD }),
    ),
  )
  expect(guesses.filter(({ status }) => status === 429)).toHaveLength(5)
})

/** Tries to sign in once from each of these addresses, and returns how many of them were refused for trying too often */
async function refusedFrom(addresses: string[], header = CLIENT_ADDRESS_HEADER) {
  const answers = await Promise.all(
    addresses.map((address) =>
      post('/auth/sign-in/email', { email: MALI.email, password: 'a guess' }, { [header]: address }),
    ),
  )
  return answers.filter(({ status }) => status === 429).length
}
const addressesIn = (network: string, count: number) =>
  Array.from({ length: count }, (_, n) => `${network}${n + 1}`)

test('making up addresses gives nobody more tries to guess a password', async () => {
  expect(await refusedFrom(addressesIn('198.51.100.', 25), 'x-forwarded-for')).toBe(5)
})

test('each address has its own tries, and a whole IPv6 network counts as one', async () => {
  expect(await refusedFrom(addressesIn('203.0.113.', 25))).toBe(0)
  expect(await refusedFrom(addressesIn('2001:db8::', 25))).toBe(5)
})

test('many addresses together cannot go on guessing one password, and its owner still gets in with a link', async () => {
  expect(await refusedFrom(addressesIn('203.0.113.', 110))).toBe(10)
  expect(await signIn(MALI.email)).toBe(429)
  expect(await signIn(OWNER.email)).toBe(200)

  const refused = await post('/auth/sign-in/email', { email: MALI.email, password: PASSWORD })
  expect(await refused.json()).toMatchObject({ detail: expect.stringMatching(/in (1 hour|5\d minutes)\.$/) })
  expect(refused.headers.get('retry-after')).toMatch(/^3[0-6]\d\d$/)

  const reset = await post(`/password-resets/${await linkForMali()}`, { password: NEW_PASSWORD })
  expect((await as(cookieOf(reset)).session.get()).data?.user?.name).toBe('Mali')
})

test('an email that no service would deliver to is refused before it reaches the database', async () => {
  const email = `${'a'.repeat(100_000)}@example.com`
  expect((await post('/sign-up', { ...MALI, email })).status).toBe(422)
})

test('who comes back within a week stays signed in, and who does not signs in again', async () => {
  let cookie = mali
  let expiresAt = Date.now() + 7 * DAY
  let now = Date.now()
  /** Moves the clock on by moving the session back, and returns the name of who is still signed in. */
  const visitAfter = async (days: number) => {
    now += days * DAY
    const back = sql.raw(`interval '${days} days'`)
    const { expiresAt: expires, updatedAt } = schema.session
    await db.postgres
      .update(schema.session)
      .set({ expiresAt: sql`${expires} - ${back}`, updatedAt: sql`${updatedAt} - ${back}` })
    // A browser forgets a cookie by itself
    if (now > expiresAt) cookie = ''
    const response = await app.fetch(new Request('http://localhost/api/session', { headers: { cookie } }))
    const [received] = response.headers.getSetCookie()
    if (received) {
      cookie = received.split(';')[0]!
      expiresAt = now + Number(/Max-Age=(\d+)/.exec(received)![1]) * 1000
    }
    return ((await response.json()) as { user: { name: string } | null }).user?.name
  }
  for (let day = 0; day < 14; day++) expect(await visitAfter(1)).toBe('Mali')
  expect(await visitAfter(6)).toBe('Mali')
  expect(await visitAfter(8)).toBeUndefined()
})

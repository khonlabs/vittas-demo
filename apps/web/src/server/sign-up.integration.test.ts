import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import { EmailSetting } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { createTestDatabases, TEST_SECRET } from '@vittas/testing'
import { sql } from 'drizzle-orm'
import type { App } from './app'
import { createAuth } from './auth'
import type { Context } from './context'
import { cookieOf, createTestApp, signUp } from './test-app'

/* Someone who installed Vittas, and strangers who want an account there. */

const PASSWORD = 'correct-horse-battery'
const MALI = { name: 'Mali', email: 'Mali@Example.com', password: PASSWORD }
const PUBLIC_URL = 'http://vittas.example.com'

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
/** What the email service received since the start of a test */
let emails: { to: string; text: string }[]
let emailFails: boolean

const emailService = Bun.serve({
  port: 0,
  async fetch(request) {
    if (emailFails) return new Response(null, { status: 500 })
    emails.push((await request.json()) as (typeof emails)[number])
    return new Response()
  },
})

const post = async (path: string, body: object, to = app) =>
  to.fetch(
    new Request(`${PUBLIC_URL}/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
const as = (cookie = '', to = app) => treaty(to, { headers: { cookie }, parseDate: false }).api
const signIn = (password: string) => post('/auth/sign-in/email', { email: 'mali@example.com', password })
const statusOf = async (answer: Promise<Response>) => (await answer).status

const setUpEmail = () =>
  db.settings.save(EmailSetting, {
    provider: 'custom',
    url: emailService.url.href,
    headers: [],
    body: '{"to":"{{to}}","text":"{{text}}"}',
    from: 'vittas@example.com',
  })
const codeIn = (text: string) => /\b\d{6}\b/.exec(text)![0]
/** A code that is certainly not the right one */
const otherThan = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')
const makeOlder = () =>
  db.postgres
    .update(schema.emailCode)
    .set({ createdAt: sql`${schema.emailCode.createdAt} - interval '2 min'` })

const create = (options: Partial<Context> = {}) =>
  createTestApp(db, {
    publicUrl: PUBLIC_URL,
    auth: createAuth(db.postgres, { secret: TEST_SECRET, publicUrl: PUBLIC_URL }),
    ...options,
  })

beforeAll(async () => {
  db = await createTestDatabases()
})
beforeEach(async () => {
  emails = []
  emailFails = false
  for (const table of [
    schema.user,
    schema.organization,
    schema.setting,
    schema.emailCode,
    schema.verification,
  ])
    await db.postgres.delete(table)
  // A new one also starts counting requests again
  app = create()
  await signUp(app)
})
afterAll(async () => {
  await emailService.stop(true)
  await db.drop()
})

test('anyone can create an account, is signed in with it, and manages nothing but their own things', async () => {
  const cookie = cookieOf(await post('/sign-up', MALI))
  const { user } = (await as(cookie).session.get()).data!
  expect(user).toMatchObject({ name: 'Mali', email: 'mali@example.com', isOperator: false })
  expect((await as(cookie).organizations.get()).data).toEqual([])
  expect((await as(cookie).settings.email.get()).status).toBe(403)
  expect(await statusOf(post('/sign-up', { ...MALI, email: 'mali@example.com' }))).toBe(409)
})

test('with sign-up turned off, only the first account can be created, and later ones need an invite link', async () => {
  const closed = create({ allowSignUp: false })
  expect((await as('', closed).session.get()).data).toMatchObject({ canSignUp: false, needsSetup: false })
  expect(await statusOf(post('/sign-up', MALI, closed))).toBe(403)

  await db.postgres.delete(schema.user)
  expect((await as('', closed).session.get()).data).toMatchObject({ canSignUp: true, needsSetup: true })
  const owner = as(await signUp(closed), closed)
  const organization = (await owner.organizations.get()).data!.at(-1)!.id
  const { data } = await owner.organizations({ organization }).invitations.post({
    email: 'mali@example.com',
    role: 'member',
  })
  expect(await statusOf(post('/sign-up', MALI, closed))).toBe(403)
  const { name, password } = MALI
  expect(await statusOf(post(`/invitations/${data!.token}/accept`, { name, password }, closed))).toBe(200)
})

test('where Vittas can send email, the account only exists once its address is confirmed with a code', async () => {
  await setUpEmail()
  const asked = await post('/sign-up', MALI)
  expect([asked.status, await asked.json()]).toEqual([202, { sent: true }])
  expect(cookieOf(asked)).toBe('')
  expect(emails).toMatchObject([{ to: 'mali@example.com' }])
  expect(await db.postgres.query.user.findFirst({ where: { name: 'Mali' } })).toBeUndefined()

  const code = codeIn(emails[0]!.text)
  expect(JSON.stringify(await db.postgres.select().from(schema.emailCode))).not.toContain(code)
  expect(await statusOf(post('/sign-up', { ...MALI, code: otherThan(code) }))).toBe(422)
  const created = await post('/sign-up', { ...MALI, code })
  expect(created.status).toBe(200)
  expect((await as(cookieOf(created)).session.get()).data?.user?.email).toBe('mali@example.com')
  expect(await db.postgres.$count(schema.emailCode)).toBe(0)

  // Nobody is sent a code for an address that has an account
  expect(await statusOf(post('/sign-up', MALI))).toBe(409)
  expect(emails).toHaveLength(1)
})

test('a code stops working after five tries, for another address, and once it is too old', async () => {
  await setUpEmail()
  await post('/sign-up', MALI)
  const code = codeIn(emails[0]!.text)
  const other = { ...MALI, email: 'other@example.com' }
  expect(await statusOf(post('/sign-up', { ...other, code }))).toBe(410)
  await Promise.all(Array.from({ length: 5 }, () => post('/sign-up', { ...MALI, code: otherThan(code) })))
  expect(await statusOf(post('/sign-up', { ...MALI, code }))).toBe(410)

  await post('/sign-up', other)
  await db.postgres.update(schema.emailCode).set({ expiresAt: new Date() })
  expect(await statusOf(post('/sign-up', { ...other, code: codeIn(emails[1]!.text) }))).toBe(410)
})

test('nobody gets more than one code a minute, and a new one replaces the last', async () => {
  await setUpEmail()
  await post('/sign-up', MALI)
  expect(await (await post('/sign-up', MALI)).json()).toEqual({ sent: false })
  expect(emails).toHaveLength(1)

  await makeOlder()
  expect(await (await post('/sign-up', MALI)).json()).toEqual({ sent: true })
  const [first, second] = emails.map(({ text }) => codeIn(text))
  if (first !== second) expect(await statusOf(post('/sign-up', { ...MALI, code: first }))).toBe(422)
  expect(await statusOf(post('/sign-up', { ...MALI, code: second }))).toBe(200)
})

test('when the email with the code cannot be sent, people can try again at once', async () => {
  await setUpEmail()
  emailFails = true
  expect(await statusOf(post('/sign-up', MALI))).toBe(422)
  emailFails = false
  expect(await (await post('/sign-up', MALI)).json()).toEqual({ sent: true })
})

test('a forgotten password can be reset with a link by email, and the answer never says who has an account', async () => {
  const cookie = cookieOf(await post('/sign-up', MALI))
  expect((await as().session.get()).data?.emailsPasswordResets).toBe(false)
  await setUpEmail()
  expect((await as().session.get()).data?.emailsPasswordResets).toBe(true)

  expect(await statusOf(post('/password-resets', { email: 'nobody@example.com' }))).toBe(204)
  // Asking many times sends one email, or anyone could fill the inbox of someone else
  const ask = () => statusOf(post('/password-resets', { email: MALI.email }))
  expect(await Promise.all([ask(), ask(), ask(), ask(), ask()])).toEqual([204, 204, 204, 204, 204])
  while (emails.length === 0) await Bun.sleep(5)
  await Bun.sleep(100)
  expect(emails).toMatchObject([{ to: 'mali@example.com' }])

  const url = new URL(/http\S+/.exec(emails[0]!.text)![0])
  expect(url.origin).toBe(PUBLIC_URL)
  expect(
    await statusOf(
      post(url.pathname.replace('reset-password', 'password-resets'), { password: 'a-new-password' }),
    ),
  ).toBe(200)
  expect((await as(cookie).session.get()).data?.user).toBeNull()
  expect(await statusOf(signIn(PASSWORD))).toBe(401)
  expect(await statusOf(signIn('a-new-password'))).toBe(200)
})

test('without the address of the web app, a link by email would lead nowhere, so none is offered', async () => {
  await setUpEmail()
  const app = createTestApp(db)
  expect((await as('', app).session.get()).data?.emailsPasswordResets).toBe(false)
})

test('one address can only try to sign up 20 times a minute', async () => {
  const answers = await Promise.all(
    Array.from({ length: 25 }, () => statusOf(post('/sign-up', { ...MALI, email: 'dev@example.com' }))),
  )
  expect(answers.filter((status) => status === 429).length).toBeGreaterThanOrEqual(5)
})

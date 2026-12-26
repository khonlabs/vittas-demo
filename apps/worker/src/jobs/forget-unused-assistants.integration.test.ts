import { afterAll, beforeAll, expect, test } from 'bun:test'
import { schema } from '@vitthas/postgres'
import { createTestDatabases } from '@vitthas/testing'
import { testContext } from '../test-context'
import { forgetUnusedAssistants } from './forget-unused-assistants'

const DAY_MS = 86_400_000
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS)

let db: Awaited<ReturnType<typeof createTestDatabases>>
let userId: string

beforeAll(async () => {
  db = await createTestDatabases()
  const [user] = await db.postgres
    .insert(schema.user)
    .values({ name: 'Tak', email: 'tak@example.com' })
    .returning()
  userId = user!.id
})
afterAll(() => db.drop())

/** An assistant that a user allowed `age` days ago, with a token that expires in `expires` days */
async function connectAssistant(clientId: string, { age, expires }: { age: number; expires: number }) {
  const { postgres } = db
  await postgres
    .insert(schema.oauthClient)
    .values({ clientId, redirectUris: ['https://assistant.example/callback'], createdAt: inDays(-age) })
  await postgres.insert(schema.oauthConsent).values({ clientId, userId, scopes: ['read'] })
  await postgres
    .insert(schema.oauthRefreshToken)
    .values({ clientId, userId, token: clientId, scopes: ['read'], expiresAt: inDays(expires) })
}

test('an assistant is forgotten once its access has expired, but a new one gets time to connect', async () => {
  await connectAssistant('in use', { age: 90, expires: 10 })
  await connectAssistant('unused', { age: 90, expires: -1 })
  await connectAssistant('new', { age: 1, expires: -1 })
  await forgetUnusedAssistants.run(testContext(db))

  const clients = await db.postgres.query.oauthClient.findMany({ orderBy: { clientId: 'asc' } })
  expect(clients.map(({ clientId }) => clientId)).toEqual(['in use', 'new'])
  const consents = await db.postgres.query.oauthConsent.findMany({ orderBy: { clientId: 'asc' } })
  expect(consents.map(({ clientId }) => clientId)).toEqual(['in use', 'new'])
  const tokens = await db.postgres.query.oauthRefreshToken.findMany()
  expect(tokens.map(({ clientId }) => clientId)).toEqual(['in use'])
})

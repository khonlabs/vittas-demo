import { type ClickHouse, compiled, connectClickHouse } from '@vittas/clickhouse'
import { createLogger } from '@vittas/runtime'
import { type createTestDatabases, TEST_SECRET } from '@vittas/testing'
import { type App, createApp } from './app'
import { createAuth } from './auth'
import { type Context, createIngestEndpoint } from './context'
import { createSelfCheck } from './self-check'

/** The API of an installation where nobody has an account yet */
export const createTestApp = (
  db: Awaited<ReturnType<typeof createTestDatabases>>,
  options: Partial<Context> = {},
) => {
  const log = createLogger('test')
  return createApp({
    ...db,
    auth: createAuth(db.postgres, { secret: TEST_SECRET }),
    log,
    selfCheck: createSelfCheck({ ...db, log }),
    allowSignUp: true,
    ingestEndpoint: createIngestEndpoint({ port: 4318 }),
    ...options,
  })
}

/** ClickHouse as it is when every question has more to read than fits in its time */
export async function withTooMuchToRead({
  addresses,
  clickhouse,
}: Awaited<ReturnType<typeof createTestDatabases>>): Promise<ClickHouse> {
  const hurried = connectClickHouse(addresses.clickhouse, { queryMs: 1_000, insertMs: 1_000 })
  const endless = compiled`SELECT sum(sipHash64(number)) FROM numbers(1000000000000) SETTINGS max_threads = 1`
  const error = await hurried.query.query(endless).then(
    () => null,
    (error: unknown) => error,
  )
  await hurried.close()
  const refuse = () => {
    throw error
  }
  return { ...clickhouse, query: new Proxy(clickhouse.query, { get: () => refuse }) }
}

/** What a browser sends back after this answer */
export const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')

const DEV = {
  name: 'Dev',
  email: 'dev@example.com',
  password: 'correct-horse-battery',
  organization: 'Team',
}

/** Creates an account and then its organization, as someone new does. Returns the cookie. */
export async function signUp(app: App, { organization, ...account } = DEV) {
  const post = (path: string, body: object, cookie = '') =>
    app.fetch(
      new Request(`http://localhost/api${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(body),
      }),
    )
  const cookie = cookieOf(await post('/sign-up', account))
  await post('/organizations', { name: organization }, cookie)
  return cookie
}

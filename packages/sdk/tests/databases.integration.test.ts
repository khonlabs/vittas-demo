import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

const DATABASE_URL = 'postgres://vittas:vittas@localhost:5432/vittas'

/** Run `bun run infra` first */
describe.each([
  ['bun', ['Bun.sql', 'postgres.js', 'pg']],
  ['node', ['postgres.js', 'pg']],
] as const)('database queries on %s', (runtime, clients) => {
  let app: TracedApp
  beforeAll(async () => {
    app = await launchTracedApp(`${import.meta.dir}/database-app.ts`, { runtime, env: { DATABASE_URL } })
  })
  afterAll(() => app[Symbol.asyncDispose]())

  test.each([...clients, 'pg-query-stream', 'pg.Query'])(
    '%s gives the query name, the shape of the SQL and database errors',
    async (client) => {
      const { spans, outline } = await app.request(`/${client}`)
      expect(outline.filter((line) => !line.endsWith('connect'))).toEqual([
        'request GET /:client',
        '  handler placeOrder',
        '    db SELECT pg_class',
        '    db SELECT missing_table',
      ])
      const [found, missing] = spans
        .filter((span) => span.name.startsWith('SELECT'))
        .toSorted((a, b) => Number(a.startNano - b.startNano))
      expect(found!.attributes).toMatchObject({
        'db.system.name': 'postgresql',
        'db.query.text': 'SELECT oid FROM pg_class WHERE relname = ? AND oid <> $1',
      })
      expect(found!.failed).toBe(false)
      expect(missing!.failed).toBe(true)
      expect(missing!.exceptions[0]!['exception.message']).toContain(
        'relation "missing_table" does not exist',
      )
      expect(JSON.stringify(spans.map((span) => [span.attributes, span.exceptions]))).not.toContain('secret')
    },
  )

  test('requests that share the only connection of a pool each have their own queries, and their wait', async () => {
    const answers = await Promise.all(Array.from({ length: 5 }, () => app.request('/pg')))
    for (const { outline } of answers)
      expect(outline.filter((line) => line.includes('SELECT'))).toEqual([
        '    db SELECT pg_class',
        '    db SELECT missing_table',
      ])
    expect(answers.at(-1)!.outline).toContain('    db pg-pool.connect')
  })

  test.concurrent.each([...clients])(
    '%s tells how many connections are busy and how much waits for one',
    async (client) => {
      await using busy = await launchTracedApp(`${import.meta.dir}/database-app.ts`, {
        runtime,
        env: { DATABASE_URL },
      })
      void fetch(`${busy.url}/${client}/busy`).catch(() => {})
      await Bun.sleep(2_200)
      await busy.stop('SIGTERM')
      const find = (name: string) => busy.collector.metrics.filter((metric) => metric.name === name)
      const [used, ...others] = find('db.client.connection.count')
      expect(others).toEqual([])
      const [waiting] = find('db.client.connection.pending_requests')
      // The average since the app started, and it took a moment until both transactions were there
      expect(used!.value).toBeWithin(0.1, 1.01)
      expect(waiting!.value).toBe(used!.value)
      expect(used!.attributes).toEqual({
        'db.client.connection.pool.name': client === 'postgres.js' ? 'vittas' : 'localhost:5432/vittas',
        'db.client.connection.state': 'used',
      })
    },
  )
})

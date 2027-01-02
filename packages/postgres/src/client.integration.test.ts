import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createTestDatabases } from '@vittas/testing'
import type { Socket } from 'bun'
import { sql } from 'drizzle-orm'
import { connectPostgres, type Database } from './client'

/** A network in front of PostgreSQL that can lose every connection without telling either side */
function createNetwork(address: URL) {
  type Link = { postgres?: Socket; early: Uint8Array[]; isLost: boolean }
  const links = new Set<Link>()
  let isDown = false
  const server = Bun.listen<Link>({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      async open(app) {
        const link: Link = { early: [], isLost: isDown }
        app.data = link
        links.add(link)
        link.postgres = await Bun.connect({
          hostname: address.hostname,
          port: Number(address.port),
          socket: {
            data(_, data) {
              if (!link.isLost) app.write(data)
            },
          },
        })
        for (const data of link.early) link.postgres.write(data)
      },
      data({ data: link }, data) {
        if (link.isLost) return
        if (link.postgres) link.postgres.write(data)
        else link.early.push(Uint8Array.from(data))
      },
      close: ({ data: link }) => void link.postgres?.end(),
    },
  })
  const through = new URL(address)
  through.host = `127.0.0.1:${server.port}`
  return {
    url: through.href,
    goDown() {
      isDown = true
      for (const link of links) link.isLost = true
    },
    comeBack() {
      isDown = false
    },
    stop: () => server.stop(true),
  }
}

let db: Awaited<ReturnType<typeof createTestDatabases>>
beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

const answerOf = async (postgres: Pick<Database, 'execute'>) =>
  (await postgres.execute(sql`select 1 as one`))[0]

test('when connections are lost without a word, what waits fails, and everything works again once the network does', async () => {
  const network = createNetwork(new URL(db.addresses.postgres))
  const postgres = connectPostgres(network.url, { max: 2, silentAfterMs: 300 })
  expect(await answerOf(postgres)).toEqual({ one: 1 })

  network.goDown()
  const waiting = [
    answerOf(postgres),
    postgres.transaction((tx) => answerOf(tx)),
    // Has to wait for one of the two connections
    answerOf(postgres),
  ]
  for (const { status } of await Promise.allSettled(waiting)) expect(status).toBe('rejected')

  network.comeBack()
  expect(await answerOf(postgres)).toEqual({ one: 1 })
  expect(await postgres.transaction((tx) => answerOf(tx))).toEqual({ one: 1 })
  await postgres.close()
  network.stop()
})

test('a statement that takes too long ends, and a slow one is not mistaken for a lost connection', async () => {
  const postgres = connectPostgres(db.addresses.postgres, { statementTimeoutMs: 1_000, silentAfterMs: 200 })
  await postgres.execute(sql`select pg_sleep(0.8)`)
  await expect(postgres.execute(sql`select pg_sleep(5)`)).rejects.toMatchObject({
    cause: { message: 'canceling statement due to statement timeout' },
  })
  await postgres.close()
})

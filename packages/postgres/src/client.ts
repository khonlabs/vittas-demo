import { setTimeout as sleep } from 'node:timers/promises'
import { SQL } from 'bun'
import { drizzle } from 'drizzle-orm/bun-sql/postgres'
import { relations } from './relations'

type Options = {
  /** How many connections at most, next to the one that only listens */
  max?: number
  /** PostgreSQL ends a statement that takes longer, such as one that waits for a lock. 0 for no limit. */
  statementTimeoutMs?: number
  /** Without an answer for this long, the connections count as lost */
  silentAfterMs?: number
}

/**
 * Bun waits for an answer forever, also when a connection broke without a word. Everything that waits would then hang for
 * good, although new connections work. So one more connection keeps asking whether PostgreSQL is there. When no answer
 * comes, all of them are replaced: what was waiting fails, and what comes next connects again.
 */
export function connectPostgres(
  url: string,
  { max = 10, statementTimeoutMs = 60_000, silentAfterMs = 10_000 }: Options = {},
) {
  const open = (connections: number) =>
    new SQL(url, {
      max: connections,
      // A little longer, or a server that doesn't even let anyone connect would look like one that refuses to
      connectionTimeout: silentAfterMs / 1000 + 5,
      connection: { statement_timeout: statementTimeoutMs },
    })
  let pool = open(max)
  let listener = open(1)

  async function replaceWhenSilent() {
    // A refusal is an answer too. It can be about too many connections, while the others go on working.
    const answer = listener`SELECT 1`.then(
      () => true,
      () => true,
    )
    if (await Promise.race([answer, sleep(silentAfterMs, false, { ref: false })])) return
    const lost = [pool, listener]
    pool = open(max)
    listener = open(1)
    await Promise.all(lost.map((client) => client.close({ timeout: 0 })))
  }
  const timer = setInterval(replaceWhenSilent, silentAfterMs).unref()

  const client = new Proxy(pool, {
    apply: (_, self, query) => Reflect.apply(pool, self, query),
    get: (_, key) => Reflect.get(pool, key),
  })
  return Object.assign(drizzle({ client, relations }), {
    async close() {
      clearInterval(timer)
      await Promise.all([pool, listener].map((client) => client.close({ timeout: 5 })))
    },
  })
}
export type Database = ReturnType<typeof connectPostgres>
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

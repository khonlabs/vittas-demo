import { listen } from './channels'
import { type PoolUse, watchPool } from './pools'
import { safely } from './safely'

type Countable = { length: number }
type MysqlPool = { _allConnections: Countable; _freeConnections: Countable; _connectionQueue: Countable }
type MysqlConnect = {
  database: string
  serverAddress: string
  serverPort?: number
  result?: { _pool?: MysqlPool }
}

/** The pool itself is never announced, but each connection that it hands out knows where it came from */
const watchMysql = () =>
  listen<MysqlConnect>('mysql2:pool:connect', {
    asyncStart: ({ result, serverAddress, serverPort, database }) =>
      safely(() => {
        if (!result?._pool) return
        const name = `${[serverAddress, serverPort].filter(Boolean).join(':')}/${database}`
        watchPool(result._pool, name, ({ _allConnections, _freeConnections, _connectionQueue }) => ({
          used: _allConnections.length - _freeConnections.length,
          waiting: _connectionQueue.length,
        }))
      }),
  })

/** A query or transaction of postgres.js. It gets the number of its connection once it has one. */
type PostgresWork = { database: string; connection: number | null }
type PostgresPool = { queries: Set<PostgresWork>; transactions: Set<PostgresWork> }

/** A busy connection takes more queries, which it runs one after another. All but the first are waiting. */
function useOfPostgres({ queries, transactions }: PostgresPool): PoolUse {
  const connectionsOf = (work: Set<PostgresWork>) => [...work].flatMap(({ connection }) => connection ?? [])
  const running = new Set(connectionsOf(queries))
  const held = connectionsOf(transactions)
  return {
    used: new Set([...running, ...held]).size,
    waiting: queries.size - running.size + (transactions.size - held.length),
  }
}

/** postgres.js says nothing about its pool that is true for longer than a moment, so count what it is working on */
function watchPostgres() {
  const pools = new Map<string, PostgresPool>()
  const poolOf = (database: string) => {
    const pool = pools.get(database) ?? { queries: new Set(), transactions: new Set() }
    pools.set(database, pool)
    watchPool(pool, database, useOfPostgres)
    return pool
  }
  const count = (channel: string, kind: keyof PostgresPool) =>
    listen<PostgresWork>(channel, {
      start: (work) => safely(() => poolOf(work.database)[kind].add(work)),
      asyncStart: (work) => safely(() => poolOf(work.database)[kind].delete(work)),
    })
  count('postgres:query', 'queries')
  count('postgres:transaction', 'transactions')
}

export function watchDriverPools() {
  watchMysql()
  watchPostgres()
}

import { replaceMethods } from './methods'
import { type PoolUse, watchPool } from './pools'
import { safely } from './safely'
import { describeSql } from './sql'
import { startStep, type Step } from './step'
import { traceCall, wrapFunction } from './wrap-function'

type Connection = { adapter?: string; hostname?: string; port?: number; database?: string }
type Adapter = {
  connectionInfo?: Connection
  /** SQLite has none */
  connections?: ({ queryCount: number } | null)[]
  queue?: unknown[]
}
type Query = Record<symbol, unknown> & Record<string, (...args: unknown[]) => unknown>

/** System names from the OpenTelemetry semantic conventions. Anything not listed uses the same name. */
const SYSTEMS: Record<string, string> = { postgres: 'postgresql' }

/** A busy connection takes more queries, which it runs one after another. All but the first are waiting. A transaction counts as one. */
function useOf({ connections = [], queue = [] }: Adapter): PoolUse {
  const counts = connections.map((connection) => connection?.queryCount ?? 0)
  const used = counts.filter((count) => count > 0).length
  return { used, waiting: queue.length + counts.reduce((sum, count) => sum + count, 0) - used }
}

/** A query starts when it is awaited or executed directly, whichever comes first */
const STARTS = ['then', 'execute', 'run']

/**
 * `Bun.sql` has no events to listen to like other libraries, but every query is the same kind of object, so it is timed from when that starts and ends.
 * The parts of a query are behind symbols that can only be found by name.
 */
function traceSql() {
  // `Bun.sql` itself reads the address of the database when it is first used, which the app may not have set yet
  const sample = new Bun.SQL('postgres://localhost')`` as unknown as Query
  const prototype = Object.getPrototypeOf(sample) as Query
  const symbols = Object.getOwnPropertySymbols(sample)
  const read = (query: Query, name: string) =>
    query[symbols.find(({ description }) => description === name) ?? Symbol()]
  const isQuery = (value: unknown): value is Query => Object.getPrototypeOf(Object(value)) === prototype

  /** A part made with another `sql` is a statement, not a value, and `sql('orders')` is a table name */
  const textOf = (query: Query): string => {
    const strings = read(query, 'strings')
    if (!Array.isArray(strings)) return String(strings)
    const values = read(query, 'values') as unknown[]
    return strings
      .flatMap((part, i) => {
        if (i >= values.length) return [part]
        const value = values[i]
        return [part, isQuery(value) ? textOf(value) : '?']
      })
      .join('')
  }

  const steps = new WeakMap<Query, Step | undefined>()
  const begin = (query: Query) => {
    if (steps.has(query)) return
    const pool = read(query, 'adapter') as Adapter
    const { adapter = 'postgres', hostname, port, database } = pool.connectionInfo ?? {}
    if (pool.connections) watchPool(pool, `${hostname}:${port}/${database}`, useOf)
    const system = SYSTEMS[adapter] ?? adapter
    const { name, text } = describeSql(textOf(query), system)
    const step = startStep({
      name,
      layer: 'db',
      native: 'Bun.sql',
      attributes: {
        'db.system.name': system,
        'db.namespace': database,
        'db.query.text': text,
        'server.address': hostname,
        'server.port': port,
      },
    })
    steps.set(query, step)
  }

  const before = (name: string, action: (query: Query, argument: unknown) => void) => {
    const original = prototype[name]!
    prototype[name] = function (this: Query, ...args) {
      safely(() => action(this, args[0]))
      return original.apply(this, args)
    }
  }
  for (const name of STARTS) before(name, begin)
  before('resolve', (query) => steps.get(query)?.end())
  before('reject', (query, error) => steps.get(query)?.end(error))
}

/** Commands that manage the connection, not commands that read or write data */
const REDIS_CONNECTION = new Set(['connect', 'close', 'duplicate', 'subscribe', 'unsubscribe'])

function traceRedis() {
  replaceMethods(Bun.RedisClient.prototype, (name, method) =>
    REDIS_CONNECTION.has(name)
      ? undefined
      : wrapFunction(method, (call, [command]) =>
          traceCall(
            startStep({
              name: String(name === 'send' ? command : name).toUpperCase(),
              layer: 'db',
              native: 'Bun.redis',
              attributes: { 'db.system.name': 'redis' },
            }),
            call,
          ),
        ),
  )
}

/** Databases built into Bun. Their internals may change between versions, in which case only this timing is missing. */
export function traceBunClients() {
  if (typeof Bun === 'undefined') return
  for (const trace of [traceSql, traceRedis]) {
    try {
      trace()
    } catch {
      // This Bun version does not have this client, or its internals changed
    }
  }
}

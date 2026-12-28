import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { InstrumentationBase, InstrumentationNodeModuleDefinition } from '@opentelemetry/instrumentation'
import { SDK_VERSION } from '@vittas/semantics'
import { now } from './clock'
import { contexts } from './contexts'
import { replaceMembers } from './members'
import { watchPool } from './pools'
import { endWhenSettled, markNew } from './promises'
import { safely } from './safely'
import { describeSql } from './sql'
import { NOTABLE_MS, startStep, type Step } from './step'
import { type AnyFunction, traceCall, wrapFunction } from './wrap-function'

const SYSTEM = 'postgresql'
const NATIVE = 'pg client'

type PgClient = { host: string; port: number; database: string }
type PgPool = {
  totalCount: number
  idleCount: number
  waitingCount: number
  once(event: 'acquire', listener: (client: PgClient) => void): void
}
type Connects<T> = { prototype: T & { connect: AnyFunction } }
type Client = Connects<unknown> & { prototype: { query: AnyFunction } }

const seen = new WeakSet<PgPool>()

/** The settings of a pool may come from the environment or a URL, so ask its first connection where it went */
function watchOnceConnected(pool: PgPool) {
  if (seen.has(pool)) return
  seen.add(pool)
  pool.once('acquire', ({ host, port, database }) =>
    watchPool(pool, `${host}:${port}/${database}`, ({ totalCount, idleCount, waitingCount }) => ({
      used: totalCount - idleCount,
      waiting: waitingCount,
    })),
  )
}

/**
 * A callback that ends the step first. `pg` calls back in the context of whoever used the connection before, which is often another request,
 * so the callback has to remember its own.
 */
function endingWith(step: Step | undefined, callback: AnyFunction): AnyFunction {
  const around = contexts.active()
  return function (this: unknown, error: unknown, ...answer: unknown[]) {
    step?.end(error ?? undefined)
    return contexts.call(around, callback, this, [error, ...answer])
  }
}

/** Asking a pool for a connection happens before every query, so it is a step only when there was a wait */
const traceConnect = <T>({ prototype }: Connects<T>, name: string, onConnect?: (self: T) => void) => {
  prototype.connect = wrapFunction(prototype.connect, (call, [callback], self) => {
    if (onConnect) safely(() => onConnect(self as T))
    const step = startStep({
      name,
      layer: 'db',
      native: NATIVE,
      attributes: { 'db.system.name': SYSTEM },
      notableMs: NOTABLE_MS,
    })
    if (typeof callback !== 'function') return traceCall(step, call)
    const connected = endingWith(step, callback)
    return step ? step.run(() => call([connected])) : call([connected])
  })
}

/** `pg` tells a query about its answer with these */
const HANDLERS = ['handleDataRow', 'handlePortalSuspended', 'handleReadyForQuery', 'handleError'] as const

/** An object that reads the answer by itself, such as those of `pg-cursor` and `pg-query-stream` */
type OwnQuery = { submit: unknown } & Partial<Record<(typeof HANDLERS)[number], AnyFunction>>

const isOwnQuery = (query: unknown): query is OwnQuery =>
  typeof (query as Partial<OwnQuery> | undefined)?.submit === 'function'

/** A cursor or a stream is over when the app has read it to the end or closed it, and then the connection is ready for the next query */
function endWithAnswer(step: Step | undefined, query: OwnQuery) {
  const around = contexts.active()
  const members = HANDLERS.filter((name) => query[name]).map((name) => {
    const handle = query[name]!
    const handleInside = (...args: unknown[]) => {
      const at = now()
      if (name === 'handleError') step?.end(args[0], at)
      try {
        return contexts.call(around, handle, query, args)
      } finally {
        // It may only find now that it could not read a row, which is an error
        if (name === 'handleReadyForQuery') step?.end(undefined, at)
      }
    }
    return [name, handleInside] as const
  })
  replaceMembers(query, Object.fromEntries(members))
}

/** A stream reads from a cursor, which has the text */
type Sql = { text?: unknown; cursor?: { text?: unknown } }

function startQuery(query: string | Sql | undefined, { host, port, database }: PgClient) {
  const sql = typeof query === 'string' ? query : (query?.text ?? query?.cursor?.text)
  if (typeof sql !== 'string') return undefined
  const { name, text } = describeSql(sql, SYSTEM)
  return startStep({
    name,
    layer: 'db',
    native: NATIVE,
    attributes: {
      'db.system.name': SYSTEM,
      'db.namespace': database,
      'db.query.text': text,
      'server.address': host,
      'server.port': port,
    },
  })
}

/** `query(sql, values, callback)`, where each of the last two can be missing, and the first can be an object with all three */
const traceQuery = ({ prototype }: Client) => {
  prototype.query = wrapFunction(prototype.query, (call, args, self) => {
    const [query] = args
    const step = safely(() => startQuery(query, self as PgClient))
    if (isOwnQuery(query)) {
      safely(() => endWithAnswer(step, query))
      return traceStart(step, call)
    }
    const last = args.findIndex((arg) => typeof arg === 'function')
    if (last !== -1) {
      const answered = endingWith(step, args[last])
      return traceStart(step, () => call(args.with(last, answered)))
    }
    if (typeof query?.callback === 'function') {
      const callback = { value: endingWith(step, query.callback), writable: true }
      return traceStart(step, () => call(args.with(0, Object.create(query, { callback }))))
    }
    return traceCall(step, call, (step, answer) => {
      // Made for this caller, unless the app has asked for another kind of Promise
      if (answer?.constructor === Promise) markNew(answer)
      return endWhenSettled(step, answer)
    })
  })
}

/** Starts work that ends the step by itself later, unless it does not even start */
const traceStart = <T>(step: Step | undefined, start: () => T) =>
  traceCall(step, start, (_, started) => started)

/** Also works when the app loads `pg` after the SDK has started, as TypeORM does */
class PgInstrumentation extends InstrumentationBase {
  constructor() {
    super('@vittas/pg', SDK_VERSION, {})
  }

  protected init() {
    // The app gets what these return in place of the module
    return [
      new InstrumentationNodeModuleDefinition('pg-pool', ['>=2.0.0 <4'], (Pool: Connects<PgPool>) => {
        safely(() => traceConnect(Pool, 'pg-pool.connect', watchOnceConnected))
        return Pool
      }),
      new InstrumentationNodeModuleDefinition('pg', ['>=8.0.3 <9'], (pg: { Client: Client }) => {
        safely(() => {
          traceConnect(pg.Client, 'pg.connect')
          traceQuery(pg.Client)
        })
        return pg
      }),
    ]
  }
}

/** A `pg` that is already loaded may be a dependency of another package in the monorepo, which the app cannot resolve from its own folder */
const LOADED = /[\\/]node_modules[\\/](?:pg[\\/]lib|pg-pool)[\\/]index\.js$/

/** Code that was given to `node -e`, or runs in a thread, has no file. What stands there can be an argument of the app. */
const mainFile = () => {
  const [, main = ''] = process.argv
  return isAbsolute(main) ? main : join(process.cwd(), 'index.js')
}

/**
 * A module is patched when it is `require`d, but the app calls the SDK after importing everything, so ask for the same module from the cache again.
 * Users then need neither `--require` nor a different import order.
 */
export function tracePg() {
  new PgInstrumentation()
  const app = createRequire(mainFile())
  const reload = (id: string) => {
    try {
      app(id)
    } catch {
      // The app does not use it
    }
  }
  for (const id of ['pg', 'pg-pool']) reload(id)
  for (const path of Object.keys(app.cache)) if (LOADED.test(path)) reload(path)
}

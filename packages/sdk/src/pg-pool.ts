import { context } from '@opentelemetry/api'
import { InstrumentationBase, InstrumentationNodeModuleDefinition } from '@opentelemetry/instrumentation'
import { SDK_VERSION } from '@vittas/semantics'
import { type AnyFunction, wrapFunction } from './methods'
import { watchPool } from './pools'
import { safely } from './safely'
import { NOTABLE_MS, startStep, traceCall } from './step'

type PgClient = { host: string; port: number; database: string }
type PgPool = {
  totalCount: number
  idleCount: number
  waitingCount: number
  once(event: 'acquire', listener: (client: PgClient) => void): void
}
type Connects<T> = { prototype: T & { connect: AnyFunction } }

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
 * Asking a pool for a connection happens before every query, so it is a step only when there was a wait. The pool calls back in the context
 * of whoever gave the connection back, which is often another request, so the callback has to remember its own.
 */
const traceConnect = <T>({ prototype }: Connects<T>, name: string, onConnect?: (self: T) => void) => {
  prototype.connect = wrapFunction(prototype.connect, (call, [callback], self) => {
    if (onConnect) safely(() => onConnect(self as T))
    const step = startStep({
      name,
      layer: 'db',
      native: 'pg client',
      attributes: { 'db.system.name': 'postgresql' },
      notableMs: NOTABLE_MS,
    })
    if (typeof callback !== 'function') return traceCall(step, call)
    const answer = context.bind(context.active(), callback)
    const connected = (error: unknown, ...connection: unknown[]) => {
      step?.end(error ?? undefined)
      return answer(error, ...connection)
    }
    return step ? step.run(() => call([connected])) : call([connected])
  })
}

/** What the instrumentation of OpenTelemetry leaves out of `pg`. It also works when the app loads `pg` after the SDK has started, as TypeORM does. */
export class PgPoolInstrumentation extends InstrumentationBase {
  constructor() {
    super('@vittas/pg-pool', SDK_VERSION, {})
  }

  protected init() {
    // The app gets what these return in place of the module
    return [
      new InstrumentationNodeModuleDefinition('pg-pool', ['>=2.0.0 <4'], (Pool: Connects<PgPool>) => {
        safely(() => traceConnect(Pool, 'pg-pool.connect', watchOnceConnected))
        return Pool
      }),
      new InstrumentationNodeModuleDefinition('pg', ['>=8.0.3 <9'], (pg: { Client: Connects<unknown> }) => {
        safely(() => traceConnect(pg.Client, 'pg.connect'))
        return pg
      }),
    ]
  }
}

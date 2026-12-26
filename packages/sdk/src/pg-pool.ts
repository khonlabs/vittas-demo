import { InstrumentationBase, InstrumentationNodeModuleDefinition } from '@opentelemetry/instrumentation'
import { SDK_VERSION } from '@vitthas/semantics'
import { type AnyFunction, wrapFunction } from './methods'
import { watchPool } from './pools'
import { safely } from './safely'

type PgClient = { host: string; port: number; database: string }
type PgPool = {
  totalCount: number
  idleCount: number
  waitingCount: number
  once(event: 'acquire', listener: (client: PgClient) => void): void
}
type PgPoolClass = { prototype: PgPool & { connect: AnyFunction } }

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

/** Finds the pools of `pg` when they are used, also in a `pg` that is loaded after the SDK has started, as TypeORM does */
export class PgPoolInstrumentation extends InstrumentationBase {
  constructor() {
    super('@vitthas/pg-pool', SDK_VERSION, {})
  }

  protected init() {
    return new InstrumentationNodeModuleDefinition('pg-pool', ['>=2.0.0 <4'], (Pool: PgPoolClass) => {
      Pool.prototype.connect = wrapFunction(Pool.prototype.connect, (call, _args, pool) => {
        safely(() => watchOnceConnected(pool as PgPool))
        return call()
      })
      // The app gets what this returns in place of the module
      return Pool
    })
  }
}

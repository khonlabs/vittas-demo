import { RUNTIME_ATTRIBUTES, RUNTIME_METRICS, type RuntimeMetric } from '@vitthas/semantics'
import { onceStarted } from './metrics'
import { safely } from './safely'

/** What a pool is doing right now */
export type PoolUse = {
  /** Connections that run a query or belong to a transaction */
  used: number
  /** Queries and transactions that can't go on until a connection is free */
  waiting: number
}

const known = new WeakSet<object>()
const pools = new Set<{ name: string; read: () => PoolUse | undefined }>()

/**
 * Drivers call this each time they come across a pool. Only the first time counts.
 * `read` is given the pool, because holding on to it would keep a pool in memory that the app is done with.
 */
export function watchPool<Pool extends object>(pool: Pool, name: string, read: (pool: Pool) => PoolUse) {
  if (known.has(pool)) return
  known.add(pool)
  const reference = new WeakRef(pool)
  pools.add({
    name,
    read: () => {
      const alive = reference.deref()
      return alive && read(alive)
    },
  })
}

/** Metrics are sent every 30 seconds. A pool that is only looked at that often hides a rush of a few seconds. */
const LOOK_MS = 1_000

/** Pools of the same database are added up, because they have the same name */
function poolMeter() {
  const sums = new Map<string, PoolUse>()
  let looks = 0
  const look = () => {
    looks++
    for (const pool of pools) {
      const use = safely(pool.read)
      if (!use) {
        pools.delete(pool)
        continue
      }
      const { used, waiting } = sums.get(pool.name) ?? { used: 0, waiting: 0 }
      sums.set(pool.name, { used: used + use.used, waiting: waiting + use.waiting })
    }
  }
  setInterval(look, LOOK_MS).unref()
  /** The average of each pool since the last time this was called */
  return () => {
    look()
    const averages = [...sums].map(([name, { used, waiting }]) => ({
      name,
      used: used / looks,
      waiting: waiting / looks,
    }))
    sums.clear()
    looks = 0
    return averages
  }
}

/** A query that waits for a connection looks slow, although the database never saw it */
export function measurePools() {
  const averages = poolMeter()
  onceStarted((meter) => {
    const create = ({ name, ...options }: RuntimeMetric) => meter.createObservableGauge(name, options)
    const connections = create(RUNTIME_METRICS.connections)
    const queue = create(RUNTIME_METRICS.connectionQueue)
    meter.addBatchObservableCallback(
      (result) => {
        for (const { name, used, waiting } of averages()) {
          const pool = { [RUNTIME_ATTRIBUTES.pool]: name }
          result.observe(connections, used, { ...pool, [RUNTIME_ATTRIBUTES.connectionState]: 'used' })
          result.observe(queue, waiting, pool)
        }
      },
      [connections, queue],
    )
  })
}

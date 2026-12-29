import type { AsyncLocalStorage } from 'node:async_hooks'
import { requireFromNext } from './next'

/** What Next.js keeps about the work that is running, such as whether it is a server action or a page */
export type WorkUnit = { type?: string; phase?: string }

export type WorkUnits = AsyncLocalStorage<WorkUnit | undefined>

let known: { storage: WorkUnits | undefined } | undefined

/** Where Next.js keeps them. 15.0 already has the storage, but does not use it for everything. */
export function workUnits() {
  known ??= {
    storage: (
      requireFromNext('app-render/work-unit-async-storage.external.js') as
        { workUnitAsyncStorage?: WorkUnits } | undefined
    )?.workUnitAsyncStorage,
  }
  return known.storage
}

/** Outside of any work that Next.js knows of */
export function leaveWorkUnit<T>(work: () => T): T {
  const storage = workUnits()
  return storage?.getStore() ? storage.run(undefined, work) : work()
}

import type { AsyncLocalStorage } from 'node:async_hooks'
import { safely, type Step, traceCall } from '@vittas/sdk'
import { requireFromNext } from './next'

/** Next.js keeps what it knows about the work that is running in storages, each in a file of its own. Older versions have fewer of them. */
const storageOf = <Value>(file: string, name: string) =>
  (requireFromNext(`app-render/${file}.external.js`) as Record<string, Storage<Value>> | undefined)?.[name]

/** `next dev` loads `instrumentation.ts` again when it changes */
const KEY = Symbol.for('vittas.nextjs')

type Storage<Value> = AsyncLocalStorage<Value | undefined> & { [KEY]?: true }

/** Whether the work is a server action or a page */
export type WorkUnit = { type?: string; phase?: string }

let known: { storage: Storage<WorkUnit> | undefined } | undefined

/** 15.0 already has this storage, but does not use it for everything */
export function workUnits() {
  known ??= { storage: storageOf<WorkUnit>('work-unit-async-storage', 'workUnitAsyncStorage') }
  return known.storage
}

/** Where what an app gives to `after()` runs. 15.0 does not have it. */
export const afterTasks = () => storageOf<object>('after-task-async-storage', 'afterTaskAsyncStorage')

/** Outside of any work that Next.js knows of */
export function leaveWorkUnit<T>(work: () => T): T {
  const storage = workUnits()
  return storage?.getStore() ? storage.run(undefined, work) : work()
}

/** Puts a step around what runs inside a storage. `start` returns nothing for work that gets none. */
export function traceRuns<Value>(
  storage: Storage<Value> | undefined,
  start: (value: Value | undefined) => Step | undefined,
) {
  if (!storage || storage[KEY]) return
  storage[KEY] = true
  const run = storage.run.bind(storage) as (value: Value | undefined, work: () => unknown) => unknown
  // Bun leaves the storage by running without a value
  storage.run = ((value: Value | undefined, work: (...args: unknown[]) => unknown, ...args: unknown[]) => {
    const call = () => work(...args)
    const step = safely(() => start(value))
    return run(value, step ? () => traceCall(step, call) : call)
  }) as typeof storage.run
}

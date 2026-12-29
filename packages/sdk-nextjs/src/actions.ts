import type { AsyncLocalStorage } from 'node:async_hooks'
import type { IncomingMessage } from 'node:http'
import { currentExchange, endWhenSettled, type Exchange, safely, startStep, traceCall } from '@vittas/sdk'
import { manifestReader } from './manifest'
import { isForAppPage, requireFromNext } from './next'

/** What Next.js keeps about the work that is running, such as whether it is a server action or a page */
type WorkUnit = { type?: string; phase?: string }

type Actions = { node?: Record<string, { exportedName?: string }> }

const readActions = manifestReader('server/server-reference-manifest.json', ({ node = {} }: Actions) => node)

/** The name in the code. One that is written inside a component has none, and a form without JavaScript only says it in its body. */
function nameOfAction({ headers }: IncomingMessage) {
  const id = headers['next-action']
  const name = typeof id === 'string' ? readActions()?.[id]?.exportedName : undefined
  return name && !name.startsWith('$$') && name !== 'default' ? name : 'server action'
}

const seen = new WeakSet<Exchange>()

function startAction(unit: WorkUnit | undefined) {
  if (unit?.type !== 'request' || unit.phase !== 'action') return undefined
  const current = currentExchange()
  // A route handler is in this phase too
  if (!current || seen.has(current) || !isForAppPage(current.request)) return undefined
  seen.add(current)
  return startStep({ name: nameOfAction(current.request), layer: 'handler', native: 'server action' })
}

/** `next dev` loads `instrumentation.ts` again when it changes */
const KEY = Symbol.for('vittas.nextjs')

type Storage = AsyncLocalStorage<WorkUnit> & { [KEY]?: true }

/**
 * Next.js has no span for a server action, but it runs each one inside this storage.
 * Without the storage, as in 15.0, what an action does shows right under its request.
 */
export function traceActions() {
  const { workUnitAsyncStorage: storage } = (requireFromNext(
    'app-render/work-unit-async-storage.external.js',
  ) ?? {}) as { workUnitAsyncStorage?: Storage }
  if (!storage || storage[KEY]) return
  storage[KEY] = true
  const run = storage.run.bind(storage) as (unit: WorkUnit | undefined, work: () => unknown) => unknown
  // Bun leaves the storage by running without a unit
  storage.run = ((unit: WorkUnit | undefined, work: (...args: unknown[]) => unknown, ...args: unknown[]) => {
    const call = () => work(...args)
    const step = safely(() => startAction(unit))
    if (!step) return run(unit, call)
    return run(unit, () => traceCall(step, call, (_, result) => endWhenSettled(step, result)))
  }) as typeof storage.run
}

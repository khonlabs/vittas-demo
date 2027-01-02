import type { IncomingMessage } from 'node:http'
import { currentExchange, type Exchange, startStep } from '@vittas/sdk'
import { manifestReader } from './manifest'
import { isForAppPage } from './next'
import { traceRuns, type WorkUnit, workUnits } from './storages'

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

/**
 * Next.js has no span for a server action, but it runs each one inside this storage.
 * Without the storage, as in 15.0, what an action does shows right under its request.
 */
export const traceActions = () => traceRuns(workUnits(), startAction)

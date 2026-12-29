import { setImmediate } from 'node:timers'
import {
  chain,
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  offer,
  safely,
  startAlone,
  traceCall,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VittasOptions,
} from '@vittas/sdk'
import { tracePages } from './page'
import { RequestTrace } from './request'
import type { ServerEntry, StartInstance } from './start'
import { traceStartContext, traceStartInstance } from './start-context'

export {
  counter,
  flush,
  gauge,
  histogram,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VittasOptions,
}

const isResponse = (value: unknown): value is Response => value instanceof Response

function endWithAnswer<T>(request: RequestTrace, answer: T): T {
  const answered = (value: unknown) => {
    if (isResponse(value)) request.endWith(value)
    else request.end(undefined)
    return value
  }
  if (!(answer instanceof Promise)) return answered(answer) as T
  return chain(answer, answered, (error) => request.end(error)) as T
}

let isReady = false
let preparing: Promise<void> | undefined

/** Start loads `src/start.ts` with the first request as well. When it cannot be loaded, Start finds the same and says so. */
async function prepare() {
  const { startInstance } = (await import('#tanstack-start-entry').catch(() => ({}))) as {
    startInstance?: StartInstance
  }
  safely(() => traceStartInstance(startInstance))
  isReady = true
}

const traced = new WeakSet<ServerEntry>()

function traceEntry<E extends ServerEntry>(entry: E): E {
  const fetch: ServerEntry['fetch'] = (...args) => {
    const handle = () => entry.fetch(...args)
    const answer = () => (isReady ? handle() : (preparing ??= prepare()).then(handle))
    return traceCall(
      safely(() => new RequestTrace(args[0])),
      answer,
      endWithAnswer,
    )
  }
  const tracedEntry = { ...entry, fetch }
  traced.add(tracedEntry)
  return tracedEntry
}

/**
 * Sends every step of a TanStack Start app to Vittas, with its logs and metrics. It goes around the server entry in `src/server.ts`.
 *
 * ```ts
 * import handler from '@tanstack/react-start/server-entry'
 *
 * export default vittas(handler)
 * ```
 */
export function vittas<E extends ServerEntry>(entry: E, options?: VittasOptions): E {
  // While the app is built, Start calls it to write its pages to files. Nobody is waiting for those.
  if (traced.has(entry) || process.env.TSS_PRERENDERING === 'true') return entry
  startAlone('tanstack-start', options, { isShared: true })
  // An app that sends no traces is left as it was
  if (!getRuntime()) return entry
  // An app can set up its own OpenTelemetry right after this, and that one comes first
  setImmediate(offer)
  safely(traceStartContext)
  safely(tracePages)
  return traceEntry(entry)
}

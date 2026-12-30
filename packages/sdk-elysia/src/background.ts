import { endWhenSettled, NOTABLE_MS, startJob, type Step, type StepOptions } from '@vittas/sdk'
import type { AnyFunction } from '@vittas/sdk'
import type { App, ElysiaContext, Route } from './app'
import { currentRequest } from './request'
import { isIterating, WatchedStream } from './stream'
import { isOurs, wrap } from './wrap'

/** A message handler can answer with several messages by being a generator */
function endJob<T>(step: Step, answer: T): T {
  if (!isIterating(answer)) return endWhenSettled(step, answer)
  new WatchedStream(answer, { open: () => step, close: (_, error) => step.end(error) })
  return answer
}

function traceMethod(
  owner: Record<string, unknown>,
  method: string,
  jobOf: (args: unknown[]) => Omit<StepOptions, 'layer'>,
) {
  const original = owner[method]
  if (typeof original !== 'function' || isOurs(original as AnyFunction)) return
  Reflect.set(
    owner,
    method,
    wrap(original as AnyFunction, (args) => startJob(jobOf(args)), endJob),
  )
}

/** The route of each connection, by the request that asked for it. Routes can share the object that has their methods. */
const routes = new WeakMap<Request, string>()

export const rememberSocket = (request: Request, { path }: Route) => void routes.set(request, path)

/** A connection can stay open for hours, so every message is a trace of its own. Elysia looks these methods up on each call. */
export function traceSocket({ path, hooks: { websocket } }: Route) {
  if (!websocket) return
  for (const event of ['message', 'open', 'drain', 'close']) {
    traceMethod(websocket as Record<string, unknown>, event, ([socket]) => {
      // Bun opens the connection while the request for it still runs
      const request = currentRequest()
      if (request) request.isUpgraded = true
      return {
        name: `WS ${routes.get((socket as { data: ElysiaContext }).data.request) ?? path} ${event}`,
        native: `WebSocket ${event}`,
        notableMs: event === 'message' ? undefined : NOTABLE_MS,
      }
    })
  }
}

/** Jobs of `@elysiajs/cron`, which keeps them in the store */
export function traceCron({ singleton }: App) {
  for (const [name, job] of Object.entries(singleton.store.cron ?? {})) {
    if (typeof job === 'object' && job !== null)
      traceMethod(job as Record<string, unknown>, 'fn', () => ({ name, native: 'cron' }))
  }
}

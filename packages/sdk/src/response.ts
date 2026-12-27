import type { ServerResponse } from 'node:http'
import { context } from '@opentelemetry/api'
import { getRPCMetadata } from '@opentelemetry/core'
import { safely } from './safely'
import type { EndFailed, Step } from './step'

type Waiting = { failed: (() => void)[]; working: Step[] }
const waiting = new WeakMap<ServerResponse, Waiting>()

/** Steps that end when the answer has been sent or the connection is lost, whichever comes first */
function waitingFor(response: ServerResponse): Waiting {
  const known = waiting.get(response)
  if (known) return known
  const steps: Waiting = { failed: [], working: [] }
  waiting.set(response, steps)
  const endAll = () => {
    // A step that failed is still among the working ones, which end without an error
    for (const end of steps.failed.splice(0)) safely(end)
    for (const step of steps.working.splice(0)) safely(() => step.endWithAnswer())
  }
  response.once('finish', endAll).once('close', endAll)
  return steps
}

const isGone = (response: ServerResponse) => response.closed || response.destroyed

/** A step that answers itself or loses the connection never calls the next one, so it ends together with the response */
export function endWithResponse(response: ServerResponse, step: Step) {
  if (!isGone(response)) waitingFor(response).working.push(step)
}

/**
 * What an error means is decided by the error handler of the app, which may turn any error into a 404.
 * So a step that failed waits for the status of the answer. When the app answers with a success, the error itself has to say.
 */
export function failWithResponse(response: ServerResponse, end: EndFailed) {
  if (isGone(response)) return end()
  waitingFor(response).failed.push(() =>
    end(response.headersSent && response.statusCode >= 400 ? response.statusCode : undefined),
  )
}

export type Next = (...signal: unknown[]) => unknown

/** Values Express uses to skip a route or router. They are not errors. */
const SKIP_SIGNALS: unknown[] = ['route', 'router']

/**
 * A `(req, res, next)` step ends when it calls `next` or answers itself, whichever comes first.
 * `end` can do something else with an error than recording it right away.
 */
export function traceMiddleware(
  step: Step | undefined,
  response: ServerResponse,
  next: Next,
  run: (next: Next) => unknown,
  end = (error?: unknown) => step?.end(error),
) {
  if (!step) return run(next)
  endWithResponse(response, step)
  const fail = (error: unknown) => {
    end(error)
    throw error
  }
  const leave: Next = (...signal) => {
    end(signal[0] && !SKIP_SIGNALS.includes(signal[0]) ? signal[0] : undefined)
    return step.exit(() => next(...signal))
  }
  try {
    const result = step.run(() => run(leave))
    return result instanceof Promise ? result.catch(fail) : result
  } catch (error) {
    return fail(error)
  }
}

/** The route pattern for the request span, such as `/orders/:id`. Without it every id would become its own route. */
export function setRoute(route: string) {
  const metadata = getRPCMetadata(context.active())
  if (metadata) metadata.route = route
}

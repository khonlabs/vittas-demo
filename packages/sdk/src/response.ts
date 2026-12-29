import { ServerResponse } from 'node:http'
import { whenAnswered } from './answered'
import { contexts } from './contexts'
import { endWhenSettled, failureOf } from './promises'
import { currentExchange, currentMetadata, type RequestMetadata } from './request-span'
import { safely } from './safely'
import type { EndFailed, Step, Timed } from './step'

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
  whenAnswered(response, endAll)
  return steps
}

/** `@fastify/express` gives every response a `headersSent` that is always false, so this asks Node.js itself too */
export const isAnswered = (response: ServerResponse): boolean =>
  response.headersSent || Reflect.get(ServerResponse.prototype, 'headersSent', response)

const isGone = (response: ServerResponse) => response.closed || response.destroyed

/** The status that nginx writes to its log when the caller did not wait for the answer */
export const CALLER_LEFT = 499

/** How `pipeline()` and `response.sendFile()` say it */
const LEFT_CODES: unknown[] = ['ERR_STREAM_PREMATURE_CLOSE', 'ECONNABORTED']

function isAboutCaller(error: Error & { code?: unknown }) {
  // Multer has no code for it
  const isAborted = error.name === 'AbortError' || error.message === 'Request aborted'
  return isAborted || LEFT_CODES.includes(error.code)
}

/**
 * Whether an error only says that the caller left during an upload or a download, which is no failure of the app.
 * Any other error is one, also when nobody waits for the answer anymore.
 */
export function saysCallerLeft(response: ServerResponse, error: unknown) {
  const { req: request } = response
  const { socket } = request
  // Libraries can hear of it before the request and the response do
  if (response.writableFinished || !socket?.destroyed || !(error instanceof Error)) return false
  // An app that gives up its answer with `response.destroy(error)` closes the connection with its own error
  if (error === response.errored) return isAboutCaller(error)
  // Writing to a caller who has left fails, such as with EPIPE
  return error === request.errored || error === socket.errored || isAboutCaller(error)
}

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
    end(isAnswered(response) && response.statusCode >= 400 ? response.statusCode : undefined),
  )
}

export type Next = (...signal: unknown[]) => unknown

/** Values Express uses to skip a route or router. They are not errors. */
const SKIP_SIGNALS: unknown[] = ['route', 'router']

/** The error that a function gave to `next`. Express goes on as usual after anything that counts as false, such as `next(null)`. */
export const errorIn = ([signal]: unknown[]) =>
  signal && !SKIP_SIGNALS.includes(signal) ? signal : undefined

/**
 * What a `(req, res, next)` function gets as its `next`. The step ends when the function calls it or answers itself, whichever comes first.
 * It adds one line to the stack of an error and not more, because Node.js lists only 10 and every function of a request adds its own.
 */
export function endWithNext(
  step: Step,
  response: ServerResponse,
  next: Next,
  end: (error?: unknown) => void,
): Next {
  safely(() => endWithResponse(response, step))
  return (...signal) => {
    end(errorIn(signal))
    const inside = contexts.enter(step.after)
    try {
      return next(...signal)
    } finally {
      contexts.enter(inside)
    }
  }
}

/**
 * Times a `(req, res, next)` function that is called with the `next` it gets here.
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
  const leave = endWithNext(step, response, next, end)
  let result: unknown
  const around = contexts.enter(step.context)
  try {
    result = run(leave)
  } catch (error) {
    end(error)
    throw error
  } finally {
    contexts.enter(around)
  }
  if (!(result instanceof Promise)) return result
  // Only a failure ends it here. Most frameworks do not wait for middleware, and what it returns says nothing about when it is done.
  const work: Timed = { run: (fn) => step.run(fn), end() {} }
  return endWhenSettled(work, result, (error) => {
    if (error !== undefined) end(error)
  })
}

/** Whether what runs now belongs to a request on `node:http` */
export const isInRequest = () => currentMetadata() !== undefined

const describeRequest = (facts: Pick<RequestMetadata, 'route' | 'error' | 'isForNobody'>) =>
  void Object.assign(currentMetadata() ?? {}, facts)

/** The route pattern for the request span, such as `/orders/:id`. Without it every id would become its own route. */
export const setRoute = (route: string) => describeRequest({ route })

/** An error that the app is about to answer. Its own status says less than the one that the caller gets. */
export function setError(thrown: unknown) {
  const error = failureOf(thrown)
  const response = currentExchange()?.response
  if (!response || !saysCallerLeft(response, error)) describeRequest({ error })
  else if (!response.headersSent) describeRequest({ isForNobody: true })
}

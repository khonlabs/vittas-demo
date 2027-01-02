import { type Context as TraceContext, createContextKey } from '@opentelemetry/api'
import {
  contexts,
  type EndFailed,
  endWhenSettled,
  failureOf,
  markNew,
  NOTABLE_MS,
  RequestSpan,
  safely,
  startStep,
  type StepOptions,
  SurroundingStep,
  type Timed,
} from '@vittas/sdk'
import { FW, NATIVE } from '@vittas/semantics'
import { describe, VALIDATOR } from './describe'
import type { Context, Handler, Match, Next, Result, Route } from './hono'
import { traceInput } from './input'
import { statusOf } from './status'
import { isUpgraded } from './upgrades'
import { isWhole, noteWhole } from './whole'

const REQUEST = createContextKey('vittas.hono.request')

export const currentRequest = () => contexts.active().getValue(REQUEST) as RequestTrace | undefined

/** A path that matches everything says nothing about the request */
const matchesEverything = ({ path }: Route) => path === '*' || path === '/*'

/** One request, from when Hono looks up the functions that it has to pass */
export class RequestTrace implements Timed {
  readonly #method: string
  /** Missing when the app calls itself with `app.request()`, because that is a part of the request it is answering */
  readonly #span: RequestSpan | undefined
  readonly #context: TraceContext
  #matches: Match[] | undefined
  /** Position of the function that has not called the next one */
  #answeredBy: number | undefined
  #hono: Context | undefined
  #step: SurroundingStep | undefined
  /** Steps that failed and wait for what the caller gets. Missing once that is known. */
  #failures: EndFailed[] | undefined = []

  constructor(request: Request) {
    this.#method = request.method
    this.#span = currentRequest()
      ? undefined
      : new RequestSpan(request, NATIVE.hono.request, () => this.#route)
    this.#context = (this.#span?.context ?? contexts.active()).setValue(REQUEST, this)
  }

  run<T>(fn: () => T): T {
    return contexts.with(this.#context, fn)
  }

  /** The app gave no answer, because `onError` failed too. The server then answers with 500. */
  end(error: unknown) {
    this.#end(500, { error: this.#failures?.length ? undefined : error })
  }

  /** Returns what to send. A handler that forgets to turn its data into an answer leaves none. */
  endWith(request: Request, response: Response | undefined) {
    // Hono finds some mistakes itself, such as a handler that forgot to return its answer, and only leaves them in the context
    const error = this.#failures?.length ? undefined : this.#hono?.error
    const status = isUpgraded(request) ? 101 : response && safely(() => statusOf(response))
    const answer = { status, response, isWhole: !!response && isWhole(response) }
    const sent = safely(() => this.#span?.send(request, response, answer))
    this.#end(status, { ...answer, error })
    return sent
  }

  #end(status: number | undefined, answer: { error: unknown; response?: Response; isWhole?: boolean }) {
    const failures = this.#failures ?? []
    this.#failures = undefined
    // Work that goes on after the answer keeps this object, and through these it would keep the whole answer in memory
    this.#hono = undefined
    this.#step = undefined
    // What an error means is decided by `onError`, which may turn any error into a 404. When it answers with a success, the error itself has to say.
    for (const end of failures) safely(() => end((status ?? 0) >= 400 ? status : undefined))
    const route = safely(() => this.#route)
    safely(() => this.#span?.end({ ...answer, route, status }))
  }

  #fail(end: EndFailed) {
    if (this.#failures) this.#failures.push(end)
    else end()
  }

  /** Replaces every function that this request passes with one that is timed. The router and its routes stay as they are. */
  trace(result: Result): Result {
    // Only the first question to the router is about this request
    if (this.#matches) return result
    const [matches, ...stash] = result
    // A route can have no function, such as after a wrong import. Hono finds that out when it calls it.
    if (matches.some(([[handler]]) => typeof handler !== 'function')) return result
    this.#matches = matches
    return [
      matches.map(([[handler, route], params], position): Match => [
        [this.#timed(handler, this.#stepOf(handler, route, position), position), route],
        params,
      ]),
      ...stash,
    ]
  }

  /**
   * The route that the request was for, such as `/orders/:id`. A guard or a cache that answers runs before the handler,
   * so the handler is looked up from there. Without one, middleware such as `serveStatic()` on `/files/*` answered.
   */
  get #route() {
    if (this.#answeredBy === undefined || !this.#matches) return undefined
    const behind = this.#matches.slice(this.#answeredBy).map(([entry]) => entry)
    const [answering, own] = behind[0]!
    if (!describe(answering).isMiddleware) return own.path
    const handlers = behind.filter(([handler]) => !describe(handler).isMiddleware).map(([, route]) => route)
    const meant = handlers.find((route) => !matchesEverything(route))
    if (meant) return meant.path
    if (!matchesEverything(own)) return own.path
    // `app.get('*', ...)` says that the app has an answer to everything, and `app.use(...)` says nothing
    return handlers[0]?.path ?? (own.method === 'ALL' ? undefined : own.path)
  }

  /** A validator tells which part of the request it checks only when that part is right, so the name is kept for the next requests */
  nameValidator(target: string) {
    // Without one, middleware adds data of its own after `next()`
    const answering = this.#answeredBy === undefined ? undefined : this.#matches?.[this.#answeredBy]
    if (!answering) return
    const description = describe(answering[0][0])
    if (description.name !== VALIDATOR) return
    description.name = `validate ${target}`
    this.#step?.rename(description.name)
  }

  #stepOf(handler: Handler, { method, path, basePath }: Route, position: number): StepOptions {
    const { name, layer, native, isMiddleware } = describe(handler)
    const attributes = basePath && basePath !== '/' ? { [FW.module]: basePath } : undefined
    // Nothing comes after the last one, so it answers even if it looks like middleware, such as `app.get('/logo.png', serveStatic())`
    const isLast = method !== 'ALL' && position === this.#matches!.length - 1
    if (!isMiddleware || isLast)
      return {
        name: name || `${this.#method} ${path}`,
        layer: 'handler',
        native: NATIVE.hono.handler,
        attributes,
      }
    return {
      attributes,
      name: name || `middleware on ${path}`,
      layer,
      native,
      notableMs: name ? undefined : NOTABLE_MS,
    }
  }

  /** Calls the function of the app itself, because every call in between adds a line to the stack of its errors */
  #timed(handler: Handler, options: StepOptions, position: number): Handler {
    const { isAsync } = describe(handler)
    const timed: Handler = (hono, next) => {
      const step = safely(() => this.#enter(handler, options, position, hono))
      const passOn: Next = () => {
        // Middleware that calls `next()` twice does not undo the first answer
        if (this.#answeredBy === position) this.#answeredBy = undefined
        return step ? step.next(next) : next()
      }
      if (!step) return handler(hono, passOn)
      let result: unknown
      const around = contexts.enter(step.context)
      try {
        result = handler(hono, passOn)
      } catch (error) {
        step.end(failureOf(error))
        throw error
      } finally {
        contexts.enter(around)
      }
      if (isAsync) markNew(result as object)
      return endWhenSettled(step, result)
    }
    // Sentry looks at the functions of a request too, and shows their names
    return Object.defineProperty(timed, 'name', { value: handler.name, configurable: true })
  }

  #enter(handler: Handler, options: StepOptions, position: number, hono: Context) {
    this.#answeredBy = position
    if (this.#hono !== hono && this.#failures) {
      this.#hono = hono
      noteWhole(hono)
      traceInput(hono, (target) => currentRequest()?.nameValidator(target))
    }
    const step = startStep(options)
    if (!step) return undefined
    const { answersErrors } = describe(handler)
    const surrounding = new SurroundingStep(options, step, {
      onFail: (end) => this.#fail(end),
      answeredError: () => (answersErrors ? hono.error : undefined),
    })
    if (this.#failures) this.#step = surrounding
    return surrounding
  }
}

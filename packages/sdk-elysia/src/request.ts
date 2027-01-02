import { type Context, createContextKey } from '@opentelemetry/api'
import {
  chain,
  contexts,
  failureOf,
  type Measured,
  MovingContext,
  NOTABLE_MS,
  now,
  RequestSpan,
  safely,
  startStep,
  type Step,
  type StepOptions,
} from '@vittas/sdk'
import { FW, NATIVE } from '@vittas/semantics'
import {
  ElysiaCustomStatusResponse,
  InvalidCookieSignature,
  NotFoundError,
  ParseError,
  ValidationError,
} from 'elysia'
import type { ElysiaContext, Route } from './app'
import { invalidField, isMismatch, reportOf, reportUnreadable } from './errors'
import { checksOf } from './routes'
import { isIterating, type Iterating, WatchedStream, whenRead } from './stream'

const REQUEST = createContextKey('vittas.elysia.request')

/** The request that the running code belongs to */
export const currentRequest = () => contexts.active().getValue(REQUEST) as RequestTrace | undefined

/**
 * Between two functions of the app, Elysia works on its own, such as when it checks a schema. We cannot wrap that work,
 * so the request has one context that points at the step that is open meanwhile, and queries of an async schema go under it.
 */
class RequestCursor extends MovingContext {
  readonly #request: Context
  #step: Step | undefined

  constructor(request: Context) {
    super()
    this.#request = request
  }

  get current() {
    return this.#step?.context ?? this.#request
  }

  enter(options: StepOptions) {
    this.#step = startStep(options)
  }

  /** Returns the step that was open, for the caller to end */
  leave() {
    const step = this.#step
    this.#step = undefined
    return step
  }
}

export const isStatus = (value: unknown) => value instanceof ElysiaCustomStatusResponse

/** Elysia turns these into the whole body at once. Anything else can be a stream, a file or an answer of the app's own making. */
function isPlain(value: unknown): boolean {
  if (typeof value === 'function') return false
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return true
  if ('toResponse' in value) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null || value instanceof Error
}

/** `return status(403)` rejects the caller just like `throw status(403)`, and a returned Error is answered as one that was thrown */
function rejectionOf(answer: unknown) {
  if (answer instanceof ElysiaCustomStatusResponse) return Number(answer.code) >= 400 ? answer : undefined
  return answer instanceof Error ? answer : undefined
}

/** What Elysia does with a kind of function of the app */
export type Role = {
  /** Elysia reads the body only when this is over */
  isBeforeBody?: boolean
  /** Whether Elysia turns this value into the answer. Without this it never does. */
  answers?: (value: unknown) => boolean
  /** Whether it can also answer by changing `context.response` */
  changesAnswer?: boolean
  /** What Elysia makes of an error from this function */
  rejects?: (error: unknown) => unknown
}

/** One call of a function of the app. Its step may end only when the request has its answer. */
export type RequestStep = Measured & {
  /** Called once with what the function failed with, or with what it returned */
  settle: (error: unknown, value?: unknown) => void
}

/** One request, from when Elysia receives it until it has the answer */
export class RequestTrace {
  readonly #request: Request
  readonly #span: RequestSpan
  readonly #cursor: RequestCursor
  readonly #findRoute: (request: Request) => Route | undefined
  #route: Route | undefined
  /** Since when no function of the app runs, so what takes time now is Elysia */
  #idleSince = now()
  #hasBody = false
  #isAnswered = false
  /** What Elysia makes the answer from, as far as the functions of the app tell */
  #answer: unknown
  #stream: WatchedStream | undefined
  /** The error that a step already has. Elysia hands the same one to every error hook. */
  #recorded: unknown
  #mismatch: unknown
  /** Ends the steps that failed. What an error means is decided by `onError`, which may turn any error into a 404. */
  #failures: ((answeredWith?: number) => void)[] = []
  #isDone = false
  /** The connection became a WebSocket. Elysia hands its errors to `onError` too, but they belong to the job that failed. */
  isUpgraded = false

  constructor(request: Request, findRoute: (request: Request) => Route | undefined) {
    this.#request = request
    this.#findRoute = findRoute
    this.#span = new RequestSpan(request, NATIVE.elysia.request, () =>
      this.#isDone ? undefined : this.#findPath(),
    )
    this.#cursor = new RequestCursor(this.#span.context.setValue(REQUEST, this))
  }

  isFor(request: Request) {
    return this.#request === request
  }

  /** The route that answers. A plugin knows its own route, but not where the app around it has put that, so the router can say more. */
  routeOf(known: Route | undefined, isPlugin: boolean) {
    this.#route ??= (isPlugin ? this.#findRoute(this.#request) : undefined) ?? known
    return this.#route
  }

  /** Nothing of the app tells the route when Elysia answers by itself, or when the caller leaves before that */
  #findPath() {
    this.#route ??= safely(() => this.#findRoute(this.#request))
    return this.#route?.path
  }

  nameOf({ method, path }: Route) {
    return `${method === 'WS' ? method : this.#request.method} ${path}`
  }

  run<T>(handle: () => T): T {
    const answered = (response: unknown) => safely(() => this.#end(undefined, response)) ?? response
    const failed = (error: unknown) => safely(() => this.#end(failureOf(error), undefined))
    return contexts.with(this.#cursor, () => {
      try {
        const response = handle()
        if (response instanceof Promise) {
          safely(() => this.#endWithCaller())
          return chain(response, answered, failed) as T
        }
        return answered(response) as T
      } catch (error) {
        failed(error)
        throw error
      }
    })
  }

  /**
   * On Bun nothing else tells that the caller has left, and a handler that waits forever would never show up.
   * On Node.js the request ends with its connection.
   */
  #endWithCaller() {
    if (!process.versions.bun) return
    const end = () => safely(() => this.#end(undefined, undefined))
    this.#request.signal?.addEventListener('abort', end, { once: true })
  }

  /** A function of the app runs now. `returned` looks at its result before the step ends. */
  call(
    role: Role,
    options: StepOptions,
    context: ElysiaContext | undefined,
    returned?: (value: unknown, step: Step) => void,
  ): RequestStep | undefined {
    this.#arrive(role.isBeforeBody, context)
    const step = startStep(options)
    if (!step) return undefined
    const before = context?.response
    const settle = (error: unknown, value?: unknown) =>
      safely(() => {
        this.#idleSince = now()
        if (error === undefined) {
          returned?.(value, step)
          if (role.answers?.(value)) this.#answerWith(value)
          else if (role.changesAnswer && context?.response !== before) this.#answerWith(context?.response)
        } else this.#answerWith(error)
        this.#leave(role, step, error ?? rejectionOf(value), error !== undefined)
      })
    return {
      context: step.context,
      run: (fn) => step.run(fn),
      settle,
      // Nobody waits for what the function returned, or it threw
      end: (error, endedAt) => (error === undefined ? step.end(undefined, endedAt) : settle(error)),
    }
  }

  /** Elysia is done with the hooks that change the input, and checks it next */
  check(route: Route, context: ElysiaContext) {
    this.#route ??= route
    this.#arrive(false, context)
    const { input } = checksOf(route)
    if (input) this.#cursor.enter(input)
    this.#idleSince = now()
  }

  /** Only the order of the functions tells what Elysia did in between */
  #arrive(isBeforeBody = false, context?: ElysiaContext) {
    this.#cursor.leave()?.end()
    if (isBeforeBody || this.#hasBody || context?.body === undefined) return
    this.#hasBody = true
    this.#recordOwnWork('parse body', 'onParse')
  }

  /** A hook can take the answer of the handler and make another one of it */
  #answerWith(value: unknown) {
    const answer = value instanceof ElysiaCustomStatusResponse ? value.response : value
    this.#isAnswered = true
    if (answer === this.#answer) return
    this.#answer = answer
    this.#stream?.end()
    this.#stream = isIterating(answer) ? this.#watch(answer) : undefined
    if (answer instanceof ReadableStream)
      whenRead(answer, (iterator) => {
        this.#stream = this.#watch(iterator)
      })
  }

  /** A streamed answer has a step of its own next to the handler, which returned long before the last part */
  #watch(parts: Iterating) {
    const stream = new WatchedStream(parts, {
      open: () =>
        contexts.with(this.#cursor, () =>
          startStep({ name: 'stream response', layer: 'handler', native: 'streamed response' }),
        ),
      close: (step, error) => {
        this.#leave({}, step, error)
        // The status went out long ago, and Elysia ends the answer as if this had been its last part
        if (this.#isDone && error !== undefined) this.#span.fail(reportOf(error))
      },
    })
    // Elysia stops reading when the caller has left, but notices it only at the next part, which may never come
    this.#request.signal?.addEventListener('abort', () => stream.end(), { once: true })
    return stream
  }

  #leave({ rejects }: Role, step: Step, failure: unknown, wasThrown = true) {
    if (failure === undefined) return step.end()
    this.#recorded = failure
    this.#fail(step, wasThrown && rejects ? rejects(failure) : failure)
  }

  /** Waits for the answer, but keeps the time that the step ended */
  #fail(step: Step, error: unknown) {
    const endedAt = now()
    const end = (answeredWith?: number) => step.end(reportOf(error), endedAt, answeredWith)
    if (this.#isDone) end()
    else this.#failures.push(end)
  }

  /** Work that Elysia did since the last function of the app. Only slow work is worth a step. */
  #recordOwnWork(name: string, native: string) {
    if (this.#isDone || now() - this.#idleSince < NOTABLE_MS) return
    startStep({ name, layer: 'pipe', native, startedAt: this.#idleSince })?.end()
  }

  /** An error reached Elysia. When no function of the app threw it, the work of Elysia between them did. */
  failed(thrown: unknown) {
    const error = failureOf(thrown)
    if (error instanceof NotFoundError || error === this.#recorded) return
    // The error of a parser that the app wrote arrives inside another one
    if (error instanceof ParseError && error.cause !== undefined && error.cause === this.#recorded) return
    this.#recorded = error
    const checking = this.#cursor.leave()
    if (error instanceof SyntaxError && !checking && !this.#isAnswered) reportUnreadable(error)
    const step = checking ?? startStep({ ...this.#ownWork(error), layer: 'pipe', startedAt: this.#idleSince })
    const invalid = invalidField(error)
    if (invalid) step?.describe({ attributes: { [FW.invalid]: invalid } })
    if (isMismatch(error)) {
      // This one is a mistake of the app, whatever the answer says
      this.#mismatch = reportOf(error)
      step?.end(this.#mismatch)
    } else if (step) this.#fail(step, error)
    this.#idleSince = now()
  }

  #ownWork(error: unknown) {
    if (error instanceof ValidationError)
      return { name: `validate ${error.type}`, native: NATIVE.elysia.pipe }
    if (error instanceof InvalidCookieSignature) return { name: 'verify cookies', native: 'cookie' }
    if (this.#isAnswered) return { name: 'serialize response', native: 'mapResponse' }
    // With `aot: false` Elysia does not say that it was reading the body
    return error instanceof ParseError || error instanceof SyntaxError
      ? { name: 'parse body', native: 'onParse' }
      : { name: 'read request', native: 'context' }
  }

  /** Returns what to send in place of the answer */
  #end(error: unknown, response: unknown): Response | undefined {
    if (this.#isDone) return undefined
    this.#cursor.leave()?.end()
    this.#findPath()
    const hasFailed = this.#recorded !== undefined || error !== undefined
    // The router of Elysia found less than we did, such as for a `HEAD` with `aot: false`
    if (!hasFailed && !this.#isAnswered && response instanceof Response && response.status === 404)
      this.#route = undefined
    // An error that Elysia does not answer gets a 500 from the server
    const status = error === undefined ? this.#statusOf(response) : 500
    if (!hasFailed) this.#recordAnswer()
    this.#isDone = true
    // An answer that says all is well does not tell what the error was, so the error itself has to
    for (const end of this.#failures) end((status ?? 0) >= 400 ? status : undefined)
    const answer = {
      route: this.#route?.path,
      status,
      response: response instanceof Response ? response : undefined,
      // A constant answer has no function
      isWhole: isPlain(this.#isAnswered ? this.#answer : this.#route?.handler),
      error: error === undefined ? this.#mismatch : reportOf(error),
    }
    const sent = this.#span.send(this.#request, answer.response, answer)
    this.#span.end(answer)
    return sent
  }

  #recordAnswer() {
    // Waiting for the first part is in the step of the stream
    if (this.#stream) return
    if (this.#isAnswered) {
      const isChecked = this.#route && checksOf(this.#route).answer
      return this.#recordOwnWork(
        isChecked ? 'validate and serialize response' : 'serialize response',
        'mapResponse',
      )
    }
    // A constant answer has no function that could tell
    if (!this.#route || typeof this.#route.handler === 'function') return
    startStep({
      name: this.nameOf(this.#route),
      layer: 'handler',
      native: NATIVE.elysia.handler,
      startedAt: this.#idleSince,
    })?.end()
  }

  /** When the connection became a WebSocket, what Elysia returns is an empty answer that nobody gets */
  #statusOf(response: unknown) {
    const status = response instanceof Response ? response.status : undefined
    const isUpgrade = this.#route?.method === 'WS' && (status ?? 200) === 200
    return isUpgrade ? 101 : status
  }
}

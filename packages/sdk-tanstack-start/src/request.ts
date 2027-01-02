import { createContextKey } from '@opentelemetry/api'
import { contexts, type EndFailed, RequestSpan, safely, type Timed } from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import { intendedStatus } from './intended'
import { asInvalidInput, invalidFieldsIn, InvalidInput } from './invalid-input'
import { functionRoute, learnFunction, routeOfFunctionAt, routeOfPath } from './route-names'
import type { FunctionMeta, Router } from './start'

const REQUEST = createContextKey('vittas.tanstack-start.request')

export const currentRequest = () => contexts.active().getValue(REQUEST) as RequestTrace | undefined

/** What nginx calls it. It is not sent, and only says that a step which failed because of it is no failure. */
const CALLER_LEFT = 499

/** What other frameworks answer to input that a validator did not accept. Start sends the error with status 200. */
const INVALID_INPUT = 400

/** A step that failed, and what it sends about that */
type Failure = { report: unknown; end: EndFailed }

/** One request, from when the server hands it to TanStack Start */
export class RequestTrace implements Timed {
  readonly #span: RequestSpan
  readonly #context
  readonly #pathname: string
  /** Missing once the app has answered, so that work it left behind does not keep the request in memory */
  #request: Request | undefined
  #router: Router | undefined
  /** The server function that the caller asked for. Others that it calls are a part of its work. */
  #called: FunctionMeta | undefined
  #isFunctionCall = false
  #route: string | undefined
  /** Errors of the SDK that stand for something else, by what that is */
  readonly #reports = new Map<string, Error>()
  /** Steps that failed and wait for what the caller gets. Missing once that is known. */
  #failures: Failure[] | undefined = []
  /** How the last step of the called function ended. That is the outermost one around it, so this is what the caller gets. */
  outcome: unknown
  /** What a validator of the called function did not accept */
  #refusedInput: unknown
  /** The body of the called function runs, or has run. Whatever is checked from then on belongs to another function. */
  isInside = false
  /** What Start answers with 500 because of. The step that threw it has it too, unless there was none, such as for an unknown function. */
  refusal: unknown
  /** A part of the page that could not be drawn */
  drawError: unknown

  constructor(request: Request) {
    this.#request = request
    this.#pathname = URL.parse(request.url)?.pathname ?? ''
    this.#span = new RequestSpan(request, NATIVE['tanstack-start'].request)
    this.#context = this.#span.context.setValue(REQUEST, this)
  }

  run<T>(fn: () => T): T {
    return contexts.with(this.#context, fn)
  }

  /** Start answers this request with a server function, and not with a route */
  expectFunction() {
    this.#isFunctionCall = true
  }

  /** Whether this function is the one that the caller asked for, which is the first to run */
  isAnswering(meta: FunctionMeta) {
    learnFunction(meta)
    if (!this.#isFunctionCall) return false
    this.#called ??= meta
    return this.#called.id === meta.id
  }

  set router(router: Router) {
    if (this.#failures) this.#router = router
  }

  /** The loaders are done, and what React draws from now on is the page */
  get isDrawing() {
    return this.#router?._serverResult !== undefined
  }

  /** Tells when the caller leaves */
  get signal() {
    return this.#request?.signal
  }

  get route() {
    return (this.#route ??= safely(() => this.#findRoute()))
  }

  /** What an error means depends on the answer, because the app may turn any error into a 404 */
  fail(error: unknown, end: EndFailed) {
    const intended = intendedStatus(error)
    if (intended) end(intended)
    else this.hold(end, this.reportOf(error))
  }

  hold(end: EndFailed, report?: unknown) {
    if (this.#failures) this.#failures.push({ report, end })
    else end()
  }

  /** The caller has to send something else, so this is no failure of the app. Any other error of a validator can be one. */
  refuseInput(error: unknown) {
    if (this.#isFunctionCall && invalidFieldsIn(error) !== undefined)
      this.#refusedInput = this.reportOf(error)
  }

  /**
   * What to send about an error. The one that Start makes from the problems of a schema quotes what the caller sent, so another one takes
   * its place. It passes several steps and counts once. So does a text that was thrown.
   */
  reportOf(error: unknown): unknown {
    if (typeof error === 'string') return this.#reportOnce(error, () => new Error(error))
    const invalid = error instanceof InvalidInput ? error : asInvalidInput(error)
    return invalid ? this.#reportOnce(`${invalid.name} ${invalidFieldsIn(invalid)}`, () => invalid) : error
  }

  #reportOnce(key: string, create: () => Error) {
    const report = this.#reports.get(key) ?? create()
    this.#reports.set(key, report)
    return report
  }

  /** Start gave no answer, so the server behind it answers with 500 */
  end(error: unknown) {
    safely(() => (this.#hasLeft(error) ? this.#endUnanswered() : this.#endFailed(error)))
  }

  /** On Bun, Start gives up when the caller does, and nobody gets an answer */
  #hasLeft(error: unknown) {
    return this.signal?.aborted === true && error === this.signal.reason
  }

  #endUnanswered() {
    this.#settle(CALLER_LEFT)
    this.#endSpan({})
  }

  #endFailed(error: unknown) {
    const isRecorded = !!this.#failures?.length
    this.#settle(500)
    this.#endSpan({ status: 500, error: isRecorded ? undefined : this.reportOf(error) })
  }

  /** Returns what to send */
  endWith(response: Response): Response {
    const request = this.#request
    const { status } = response
    const sent = request && safely(() => this.#span.send(request, response, { status }))
    safely(() => this.#endAnswered(response))
    return sent ?? response
  }

  #endAnswered(response: Response) {
    const { status } = response
    if (status >= 500 && this.#hasLeft(this.refusal)) return this.#endUnanswered()
    const error = status >= 500 && !this.#failures?.length ? this.reportOf(this.refusal) : undefined
    this.#settle(status)
    const page = this.#router?.serverSsr
    const end = () =>
      this.#endSpan({ status, response, error: status < 400 ? this.#findHiddenError() : error })
    // The rest of a page follows while it is sent. Only Start knows when that is over.
    if (page) page.onCleanup(() => safely(end))
    else end()
  }

  #settle(status: number) {
    const failures = this.#failures ?? []
    this.#failures = undefined
    // When the app answers with a success, the error itself has to say what it means
    for (const { report, end } of failures)
      safely(() => end(status >= 400 ? status : this.#isRefusedInput(report) ? INVALID_INPUT : undefined))
    this.#request = undefined
  }

  #isRefusedInput(report: unknown) {
    return report !== undefined && report === this.#refusedInput
  }

  #findRoute() {
    if (this.#called) return functionRoute(this.#called)
    return routeOfFunctionAt(this.#pathname) ?? routeOfPath(this.#router, this.#pathname)
  }

  /** Start answers with status 200 when a server function or a part of a page fails, and only says so in the body */
  #findHiddenError() {
    const error = this.#isFunctionCall ? this.outcome : this.drawError
    if (intendedStatus(error)) return undefined
    const report = this.reportOf(error)
    return this.#isRefusedInput(report) ? undefined : report
  }

  #endSpan(answer: { status?: number; response?: Response; error?: unknown }) {
    this.#span.end({ ...answer, route: this.route })
    this.#router = undefined
    this.outcome = undefined
    this.#refusedInput = undefined
    this.refusal = undefined
    this.drawError = undefined
  }
}

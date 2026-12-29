import { createContextKey } from '@opentelemetry/api'
import { contexts, type EndFailed, RequestSpan, safely, type Timed } from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import { intendedStatus } from './intended'
import { invalidFieldsIn, invalidInput } from './invalid-input'
import { functionRoute, learnFunction, routeOfFunctionAt, routeOfPath } from './route-names'
import type { FunctionMeta, Router } from './start'

const REQUEST = createContextKey('vittas.tanstack-start.request')

export const currentRequest = () => contexts.active().getValue(REQUEST) as RequestTrace | undefined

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
  readonly #invalid = new Map<string, Error>()
  /** Steps that failed and wait for what the caller gets. Missing once that is known. */
  #failures: EndFailed[] | undefined = []
  /** How the last step ended. Around a server function that is the outermost one, so this is what its caller gets. */
  outcome: unknown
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
    else this.hold(end)
  }

  hold(end: EndFailed) {
    if (this.#failures) this.#failures.push(end)
    else end()
  }

  /**
   * What to send about an error. The one of a validator can quote what the caller sent, so another one takes its place.
   * It passes several steps, and Start makes a new one from it, but it counts once.
   */
  reportOf(error: unknown): unknown {
    const fields = invalidFieldsIn(error)
    return fields ? this.reportInvalid(fields, (error as Error).stack) : error
  }

  reportInvalid(fields: string, stack?: string) {
    const report = this.#invalid.get(fields) ?? invalidInput(fields, stack)
    this.#invalid.set(fields, report)
    return report
  }

  /** Start gave no answer, so the server behind it answers with 500 */
  end(error: unknown) {
    const isRecorded = !!this.#failures?.length
    this.#settle(500)
    this.#endSpan({ status: 500, error: isRecorded ? undefined : this.reportOf(error) })
  }

  endWith(response: Response) {
    const { status } = response
    this.#settle(status)
    const page = this.#router?.serverSsr
    // The rest of a page follows while it is sent. Only Start knows when that is over.
    if (page) page.onCleanup(() => safely(() => this.#endSpan({ status, response })))
    else this.#endSpan({ status, response })
  }

  #settle(status: number) {
    const failures = this.#failures ?? []
    this.#failures = undefined
    // When the app answers with a success, the error itself has to say what it means
    for (const end of failures) safely(() => end(status >= 400 ? status : undefined))
    this.#request = undefined
  }

  #findRoute() {
    if (this.#called) return functionRoute(this.#called)
    return routeOfFunctionAt(this.#pathname) ?? routeOfPath(this.#router, this.#pathname)
  }

  /** Start answers with status 200 when a server function or a part of a page fails, and only says so in the body */
  #findHiddenError() {
    const error = this.#isFunctionCall ? this.outcome : this.drawError
    return intendedStatus(error) ? undefined : this.reportOf(error)
  }

  #endSpan(answer: { status: number; response?: Response; error?: unknown }) {
    this.#span.end({ error: this.#findHiddenError(), ...answer, route: this.route })
    this.#router = undefined
    this.outcome = undefined
    this.drawError = undefined
  }
}

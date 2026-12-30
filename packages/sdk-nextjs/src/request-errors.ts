import { type Context, type Span, trace } from '@opentelemetry/api'
import {
  contexts,
  currentExchange,
  failEntry,
  isAborted,
  recordException,
  startJob,
  type Step,
  stepThatThrew,
} from '@vittas/sdk'

/**
 * Where the errors of a request belong, by its headers, the only thing of a request that Next.js passes to `onRequestError` as it is.
 * React may go on with a page from the work of another request, such as when both wait for the same data, so the running step says less.
 */
const places = new WeakMap<object, Context>()

/** Next.js writes an error on the span that is running, and then reports the same one to `onRequestError` */
const recordOnce = (span: Span) => {
  span.recordException = (error) => recordException(span, error)
}

const isOfNext = (key: string) =>
  key === 'http.route' || key === 'http.status_code' || key.startsWith('next.')

/**
 * Next.js describes the request on the span around its own, and says the route is `/_error` when it shows that page.
 * The SDK knows better once the request is over, so until then only what the app adds is kept.
 */
function keepDescription(span: Span) {
  const { setAttribute, setAttributes } = span
  const isWritable = (key: string) => !isOfNext(key) || !currentExchange()
  span.setAttribute = (key, value) => (isWritable(key) ? setAttribute.call(span, key, value) : span)
  span.setAttributes = (attributes) =>
    setAttributes.call(
      span,
      Object.fromEntries(Object.entries(attributes).filter(([key]) => isWritable(key))),
    )
}

/** Called when Next.js begins with a request, and again after the proxy */
export function rememberRequest() {
  const headers = currentExchange()?.request.headers
  if (!headers || places.has(headers)) return
  const active = contexts.active()
  places.set(headers, active)
  const span = trace.getSpan(active)
  if (!span) return
  keepDescription(span)
  recordOnce(span)
}

/** The step that answers a request says better where an error happened than the request does */
export function rememberHandler(step: Step) {
  const headers = currentExchange()?.request.headers
  if (headers) places.set(headers, step.context)
  recordOnce(step.span)
}

type RequestErrorContext = {
  routerKind: string
  routePath: string
  /** Such as `render` or `action` */
  routeType: string
  /** Set when a page is made again, which is `stale` when the caller has got an older one already */
  revalidateReason?: string
}

/** How Next.js refuses a body before it calls an API route. An error of the app with a status is answered with 500, so its message has to say it. */
const REFUSED_BODY = /^(?:Invalid JSON|Invalid body|Body exceeded .+ limit)$/

const isRefusedBody = (error: unknown, { routerKind, routeType }: RequestErrorContext) =>
  routerKind === 'Pages Router' &&
  routeType === 'route' &&
  error instanceof Error &&
  'statusCode' in error &&
  REFUSED_BODY.test(error.message)

/** An error that Next.js reports. A page often has status 200 by then, and shows the error in one part of it, so the status says nothing. */
export function recordRequestError(error: unknown, headers: object, about: RequestErrorContext) {
  if (isRefusedBody(error, about)) return
  const place = places.get(headers) ?? contexts.active()
  const isRunning = contexts.with(place, currentExchange) !== undefined
  if (!isRunning || about.revalidateReason === 'stale') recordLate(error, place, about)
  else contexts.with(place, () => failEntry(error, 500))
}

/** The caller got an older copy of the page and the new one failed, or the answer was over by then. So the request itself went well. */
function recordLate(error: unknown, parent: Context, { routeType, routePath }: RequestErrorContext) {
  // Next.js reports some of them twice, and work that is given up because the caller has left did not fail
  if (stepThatThrew(error) || isAborted(error)) return
  startJob({ name: `${routeType} ${routePath}`, native: 'work after the answer', parent })?.end(error)
}

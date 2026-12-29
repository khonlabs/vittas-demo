import { type Context, type Span, trace } from '@opentelemetry/api'
import { contexts, currentExchange, failEntry, recordException, type Step } from '@vittas/sdk'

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

/** An error that Next.js reports. A page often has status 200 by then, and shows the error in one part of it, so the status says nothing. */
export const recordRequestError = (error: unknown, headers: object) =>
  contexts.with(places.get(headers) ?? contexts.active(), () => failEntry(error, 500))

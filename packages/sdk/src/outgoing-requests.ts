import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import type { ClientRequest, IncomingMessage } from 'node:http'
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api'
import { isTracingSuppressed } from '@opentelemetry/core'
import { now } from './clock'
import { contexts } from './contexts'
import { describeUrl } from './path'
import { sendContext, senderOf } from './propagation'
import { safely } from './safely'
import { startStep, type Step } from './step'
import { warn } from './warn'

/** The headers of a request that is about to be sent */
type Headers = { get(name: string): unknown; set(name: string, value: string): void }

const TRACE_PARENT = 'traceparent'

/** The app has passed on the header that it got, or asked us for one. Any other is of its own OpenTelemetry, which can be in the same trace. */
function isOurs(header: unknown, step: Step) {
  const [, traceId, spanId] = String(header).split('-')
  if (traceId !== step.span.spanContext().traceId) return false
  const active = contexts.active()
  return spanId === senderOf(active) || spanId === trace.getSpanContext(active)?.spanId
}

/** Lets the other service continue the trace, unless the app has said which one */
function link(step: Step, headers: Headers) {
  const own = headers.get(TRACE_PARENT)
  if (own !== undefined && !isOurs(own, step)) return
  const sent = sendContext(step.context)
  for (const [name, value] of Object.entries(sent)) headers.set(name, value)
}

/** What Sentry sends about the app. Since version 11 it only says so to itself, without OpenTelemetry. */
const TO_SENTRY = /\/api\/\d+\/envelope\/\?.*\bsentry_key=/

/** `answeredAt` is when the headers of the answer came */
const requests = new WeakMap<object, { step: Step; answeredAt?: number }>()

/** Requests outside of any work, such as at startup, are nothing that anyone asked for */
function begin(request: object, native: string, method: string, url: string) {
  // How libraries that send data like this one ask not to be measured
  if (isTracingSuppressed(context.active()) || TO_SENTRY.test(url)) return undefined
  const address = method === 'CONNECT' ? undefined : describeUrl(url)
  const step = startStep({
    name: address ? `${method} ${address.target}` : method,
    layer: 'external',
    native,
    kind: SpanKind.CLIENT,
    attributes: {
      'http.request.method': method,
      'url.full': address?.url,
      'server.address': address?.host,
      'server.port': address?.port,
    },
  })
  if (step) requests.set(request, { step })
  return step
}

function answered(request: object, status: number | undefined) {
  const known = requests.get(request)
  if (!known || !status) return
  known.answeredAt = now()
  const { step } = known
  step.describe({ attributes: { 'http.response.status_code': status } })
  if (status < 400) return
  step.span.setAttribute('error.type', String(status)).setStatus({ code: SpanStatusCode.ERROR })
}

/** The app gave up on purpose, for example because its own caller has left. A time limit is no purpose. */
export const isAborted = (error: unknown) =>
  error instanceof Error &&
  // The second one is the reason in the `request.signal` of Next.js
  (error.name === 'AbortError' || error.name === 'ResponseAborted') &&
  (error.cause as Error | undefined)?.name !== 'TimeoutError'

const end = (request: object, error?: unknown) =>
  requests.get(request)?.step.end(isAborted(error) ? undefined : (error ?? undefined))

/** The connection of an answer that the app does not read stays open for long, which has nothing to do with how fast the other service was */
function endUnread(request: object) {
  const known = requests.get(request)
  known?.step.end(undefined, known.answeredAt)
}

/** What a subscriber throws ends the whole process, because Node.js reports it as an uncaught exception */
function on<Message>(channel: string, watch: (message: Message) => void) {
  const listener = (message: unknown) => safely(() => watch(message as Message))
  subscribe(channel, listener)
  return { channel, listener }
}

/** These add headers, so they have to see the ones of the app first */
const linking: ReturnType<typeof on>[] = []

/** The app can have set up an OpenTelemetry of its own after the SDK. Going first would leave a request with two headers, and then neither counts. */
export function linkAfterApp() {
  for (const { channel, listener } of linking) {
    unsubscribe(channel, listener)
    subscribe(channel, listener)
  }
}

/** The port is only in the `Host` header, which the app can also set to the name of another host */
function addressOf({ protocol, host, path }: ClientRequest, header: unknown) {
  const name = host.includes(':') ? `[${host}]` : host
  const authority = typeof header === 'string' && header.startsWith(name) ? header : name
  // A proxy gets the whole address
  return path.startsWith('/') ? `${protocol}//${authority}${path}` : path
}

/** Requests with `node:http` and the many libraries on top of it, such as axios */
function watchNodeHttp() {
  type Message = { request: ClientRequest; response: IncomingMessage; error: unknown }
  const responses = new WeakMap<ClientRequest, IncomingMessage>()
  linking.push(
    on<Message>('http.client.request.created', ({ request }) => {
      const step = begin(
        request,
        'HTTP client',
        request.method,
        addressOf(request, request.getHeader('host')),
      )
      if (!step) return
      // The last event of every request, when the answer was read and also when there was none.
      // Listening to `response` would keep Node.js from throwing away an answer that the app does not read.
      request.once('close', () => {
        const response = responses.get(request)
        if (response?.readableFlowing === null) endUnread(request)
        else end(request, response?.errored)
      })
      // Headers that were given as a list are already on their way
      if (request.headersSent) return
      link(step, {
        get: (name) => request.getHeader(name),
        set: (name, value) => request.setHeader(name, value),
      })
    }),
  )
  on<Message>('http.client.response.finish', ({ request, response }) => {
    responses.set(request, response)
    answered(request, response.statusCode)
  })
  on<Message>('http.client.request.error', ({ request, error }) => end(request, error))
}

type UndiciRequest = {
  origin: unknown
  path: string
  method: string
  /** A name, its value, the next name and so on, or one text in older versions */
  headers: unknown
  addHeader(name: string, value: string): void
}

/** `addHeader` alone would add a second one with the same name, and then neither counts */
function headersOf(request: UndiciRequest): Headers {
  const { headers } = request
  const list: unknown[] = Array.isArray(headers) ? headers : []
  const indexOf = (name: string) =>
    list.findIndex((part, index) => index % 2 === 0 && String(part).toLowerCase() === name)
  return {
    get: (name) => {
      if (typeof headers === 'string') return new RegExp(`^${name}: (.*)$`, 'im').exec(headers)?.[1]
      const index = indexOf(name)
      return index === -1 ? undefined : list[index + 1]
    },
    set: (name, value) => {
      const index = indexOf(name)
      if (index === -1) request.addHeader(name, value)
      else list[index + 1] = value
    },
  }
}

/** What Node.js gives as the reason when it finds an answer that the app has dropped without reading it */
const DROPPED = 'Response object has been garbage collected'

/** `fetch` and undici, on Bun as well */
function watchFetch() {
  type Message = { request: UndiciRequest; response: { statusCode: number }; error: unknown }
  linking.push(
    on<Message>('undici:request:create', ({ request }) => {
      const step = begin(request, 'fetch', request.method, `${String(request.origin)}${request.path}`)
      if (step) link(step, headersOf(request))
    }),
  )
  on<Message>('undici:request:headers', ({ request, response }) => answered(request, response.statusCode))
  on<Message>('undici:request:trailers', ({ request }) => end(request))
  on<Message>('undici:request:error', ({ request, error }) =>
    error === DROPPED ? endUnread(request) : end(request, error),
  )
}

/** Requests to other services. The runtime announces them, so nothing that the app calls has to be replaced. */
export function traceOutgoingRequests() {
  watchNodeHttp()
  if (process.versions.bun && Bun.semver.satisfies(Bun.version, '<1.5.0'))
    return warn('Bun tells about requests made with `fetch` from version 1.5 on, so they are missing here.')
  watchFetch()
}

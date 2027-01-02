import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  type Attributes,
  type Context,
  type Span,
  SpanKind,
  SpanStatusCode,
  type TextMapGetter,
  trace,
} from '@opentelemetry/api'
import { deleteRPCMetadata, getRPCMetadata, type RPCMetadata } from '@opentelemetry/core'
import { FW, SWITCHING_PROTOCOLS } from '@vittas/semantics'
import { AnswerStart } from './answer-start'
import { answeredSize, receivedSize } from './body-size'
import { isFile, isStreamed } from './bun-answers'
import { epochOf, now } from './clock'
import { contexts } from './contexts'
import { withEntry } from './entry'
import { recordFailure } from './failure'
import { shapeOf } from './path'
import { receiveInto } from './propagation'
import { getRuntime } from './runtime'
import { safely } from './safely'
import { keepEnclosing } from './step'
import { watchBody } from './watched-body'

const fromHeaders: TextMapGetter<Headers> = {
  get: (headers, key) => headers.get(key) ?? undefined,
  keys: (headers) => [...headers.keys()],
}

/** A load balancer may send no `Host`, and anyone can send one that is not an address. Frameworks only read the path, so the app answers these too. */
function addressOf(url: string) {
  const address = URL.parse(url)
  if (!address) return { 'url.path': shapeOf(/^(?:\w+:\/\/[^/]*)?([^?#]*)/.exec(url)![1]!) }
  const { protocol, hostname, port, pathname } = address
  return {
    'url.scheme': protocol.slice(0, -1),
    'url.path': shapeOf(pathname),
    'server.address': hostname,
    'server.port': port ? Number(port) : undefined,
  }
}

/** The two sides of a request on `node:http` */
export type Exchange = { request: IncomingMessage; response: ServerResponse }

/** What is known about a request on `node:http` before it ends. It is in the context, for whoever finds out more. */
export type RequestMetadata = RPCMetadata & {
  /** From `now()`, once it is over */
  endedAt?: number
  /** Let go of when the request is over, because a timer or a Promise that the app started in it can keep the context forever */
  exchange?: Exchange
  /** What is left of it when the caller did not wait for the whole answer: the errors of the connection */
  connection?: unknown[]
  /** The app answers with an error because of this. The status says whether that is a failure. */
  error?: unknown
  /** The caller left first, and the app only answers because of that. Nobody gets this answer. */
  isForNobody?: boolean
  /** It has reached the framework, or something that was measured belongs to it */
  isHandled?: boolean
  /** The route as far as the framework knows it. The caller can leave before the framework is done with the request. */
  routeSoFar?: () => string | undefined
}

export const currentMetadata = () => getRPCMetadata(contexts.active()) as RequestMetadata | undefined

/** The request on `node:http` that the running work belongs to, until it is over */
export const currentExchange = () => currentMetadata()?.exchange

type RequestStart = {
  method: string
  native: string
  startTime: number
  attributes: Attributes
  sender: Context
}

/** The span around everything that an app does for one request. `sender` is the context that came with it. */
export function startRequest({ method, native, startTime, attributes, sender }: RequestStart) {
  // Requests are only watched after the SDK has started
  const { tracer, framework } = getRuntime()!
  return tracer.startSpan(
    method,
    {
      kind: SpanKind.SERVER,
      startTime,
      attributes: {
        [FW.name]: framework,
        [FW.layer]: 'request',
        [FW.native]: native,
        'http.request.method': method,
        ...attributes,
      },
    },
    sender,
  )
}

/** An answer with status 500 or higher is a failure of the app, also when nobody saw an error */
export function describeAnswer(span: Span, method: string, status?: number, route?: string) {
  if (route) span.setAttribute('http.route', route).updateName(`${method} ${route}`)
  if (!status) return
  span.setAttribute('http.response.status_code', status)
  if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR })
}

export type Answer = {
  route?: string
  status?: number
  response?: Response
  /** The framework made the whole body before it answered, so it is certainly not a stream */
  isWhole?: boolean
  /** An error that belongs to none of the steps */
  error?: unknown
}

/** Bun aborts a request that became a WebSocket when that is closed */
const untilClosed = ({ signal }: Request) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve()
    signal.addEventListener('abort', () => resolve(), { once: true })
  })

/** A request that no `node:http` follows, such as with `Bun.serve()` */
export type OwnRequest = {
  readonly span: Span
  readonly start: AnswerStart
  endedAt?: number
  /** Let go of when the request is over, because it holds on to the whole request */
  hasLeft?: () => boolean
  /** The caller left first, and the app only answers because of that */
  isForNobody?: boolean
  /** For a stream and a WebSocket: when it is over, and what broke it if it did not end well */
  over?: Promise<unknown>
}

/** One HTTP request, for frameworks that take a web `Request` and may run without `node:http` */
export class RequestSpan {
  /** Steps of the request run in this context */
  readonly context: Context
  readonly #method: string
  /** Missing when the app runs on `node:http`, where `node-requests.ts` has opened the span and will end it */
  readonly #own: OwnRequest | undefined
  readonly #metadata: RequestMetadata | undefined
  readonly #startedAt = now()
  readonly #startTime = epochOf(this.#startedAt)

  constructor(request: Request, native: string, routeSoFar?: () => string | undefined) {
    const outer = contexts.active()
    this.#method = request.method
    this.#metadata = getRPCMetadata(outer)
    if (this.#metadata) Object.assign(this.#metadata, { isHandled: true, routeSoFar })
    const sender = this.#metadata ? undefined : receiveInto(outer, request.headers, fromHeaders)
    this.#own = sender && {
      span: this.#start(request, native, sender),
      start: new AnswerStart(this.#startedAt),
      hasLeft: () => request.signal.aborted,
    }
    // When the app calls itself, that request is another one than the one that came in, so it must not find the metadata
    this.context =
      sender && this.#own
        ? withEntry(trace.setSpan(sender, this.#own.span), this.#own)
        : withEntry(deleteRPCMetadata(outer), this.#metadata!)
  }

  #start({ method, url, headers }: Request, native: string, sender: Context) {
    // An app can call itself, such as with `app.handle()`, from a step that is too fast to be sent on its own
    keepEnclosing(sender)
    return startRequest({
      method,
      native,
      startTime: this.#startTime,
      attributes: { ...addressOf(url), ...receivedSize(method, headers.get('content-length')) },
      sender,
    })
  }

  /**
   * The framework is done, and its answer goes out now. A stream has to be sent as what this returns, and the request ends with it.
   * On `node:http` the connection tells all that by itself.
   */
  send(
    request: Request,
    response: Response | undefined,
    { status, isWhole }: Pick<Answer, 'status' | 'isWhole'>,
  ): Response | undefined {
    const own = this.#own
    if (!own) return response
    if (isWhole) own.start.sendPart()
    else own.start.sendHeaders()
    if (status === SWITCHING_PROTOCOLS) {
      own.over = untilClosed(request)
      return response
    }
    // Nobody reads the body of an answer to `HEAD`
    if (!response || isWhole || this.#method === 'HEAD' || !isStreamed(response)) return response
    const { promise, resolve } = Promise.withResolvers<unknown>()
    own.over = promise
    return watchBody(response, { part: () => own.start.sendPart(), over: resolve })
  }

  /** Something went wrong after the answer had begun, so its status does not say so */
  fail(error: unknown) {
    const span = trace.getSpan(this.context)
    if (span) recordFailure(span, error, 500)
  }

  end(answer: Answer) {
    if (answer.route && this.#metadata) this.#metadata.route = answer.route
    const over = this.#own?.over
    if (!over) return this.#end(answer)
    void over.then((broken) => safely(() => this.#end({ ...answer, error: answer.error ?? broken })))
  }

  #end({ route, status: answered, response, isWhole = false, error }: Answer) {
    const endedAt = now()
    const method = this.#method
    const span = trace.getSpan(this.context)
    if (span && error !== undefined) recordFailure(span, error)
    if (!this.#own) return
    const { span: own, start, isForNobody } = this.#own
    const status = isForNobody ? undefined : answered
    this.#own.hasLeft = status === undefined ? () => true : undefined
    describeAnswer(own, method, status, route)
    const readable = response && !isFile(response) ? response : undefined
    if (readable) own.setAttributes(answeredSize(method, readable, isWhole))
    const contentType = readable?.headers.get('content-type') ?? null
    start.describe(own, { method, statusCode: status ?? null, contentType }, endedAt)
    this.#own.endedAt = endedAt
    own.end(this.#startTime + endedAt - this.#startedAt)
  }
}

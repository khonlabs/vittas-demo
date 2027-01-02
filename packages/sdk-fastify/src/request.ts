import type { IncomingMessage } from 'node:http'
import { type Context, trace } from '@opentelemetry/api'
import { getRPCMetadata, type RPCMetadata } from '@opentelemetry/core'
import {
  contexts,
  failureOf,
  failWithResponse,
  NOTABLE_MS,
  now,
  safely,
  setRoute,
  startStep,
  type Step,
  type StepOptions,
  watchStream,
  whenAnswered,
} from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import type { Reply, Request } from './fastify'
import { partOf, withoutInput } from './rejection'

type OwnWork = Pick<StepOptions, 'name' | 'layer' | 'native'>

/** What Fastify does itself between the functions of the app */
export const WORK = {
  read: { name: 'read request', layer: 'pipe', native: 'router' },
  parse: { name: 'parse body', layer: 'pipe', native: 'content type parser' },
  validate: { name: 'validate request', layer: 'pipe', native: NATIVE.fastify.pipe },
  handle: { name: 'run handler', layer: 'handler', native: NATIVE.fastify.handler },
  write: { name: 'write response', layer: 'request', native: 'serializer' },
} satisfies Record<string, OwnWork>

/**
 * One request, from its first hook until the answer is sent.
 * A step ends when its function is done or when someone answers, whichever comes first.
 */
export class RequestState {
  readonly #reply: Reply
  /** Around the hooks and the handler. Fastify calls some of them from inside others, but they come after one another. */
  readonly #context: Context
  /** Functions of the app that are working, with the innermost last */
  readonly #open: Step[] = []
  /** An error goes on to other functions after the one that threw it, and they are not to blame */
  readonly #errors: unknown[] = []
  #work: OwnWork = WORK.read
  /** The caller has the answer or is gone */
  #isOver = false
  /** What was still working when the caller left without an answer */
  #cut: Step | undefined
  /** When the last function of the app was done, which is when Fastify went on with its own work */
  #idleSince = now()

  constructor(reply: Reply, context: Context) {
    this.#reply = reply
    this.#context = context
  }

  /** A hook or handler */
  start(options: StepOptions) {
    // What is left after the handler is the answer
    if (options.layer === 'handler') this.#work = WORK.write
    return this.#opened(this.#startBeside(options))
  }

  /** A hook that runs once the caller has the answer, so the answer neither ends it nor says what its error means */
  startLate(options: StepOptions) {
    this.finish()
    return this.start(options)
  }

  /** The answer was sent, or the caller left. What still runs is no longer about the answer. */
  finish() {
    if (!this.#isOver && !this.#reply.raw.writableFinished) this.#cut = this.#open.at(-1)
    this.answered()
    this.#isOver = true
  }

  /** Something that the running function asked Fastify for */
  startInside(options: StepOptions) {
    return this.#opened(startStep(options))
  }

  #startBeside(options: StepOptions) {
    // Entering a context takes time, and most functions are called from the right one
    if (contexts.active() === this.#context) return startStep(options)
    return contexts.with(this.#context, () => startStep(options))
  }

  #opened(step: Step | undefined) {
    if (step) this.#open.push(step)
    return step
  }

  end(step: Step, error?: unknown) {
    const position = this.#open.indexOf(step)
    // It has already ended, because it answered the request before it was done or because the caller left
    if (position === -1) return this.#failLate(error)
    this.#open.splice(position, 1)
    this.#idleSince = now()
    if (error === undefined || this.#errors.includes(error)) step.end(undefined, this.#idleSince)
    else this.#fail(step, error, this.#idleSince)
  }

  /** Fastify is done with one kind of work and goes on with another, after the functions in between */
  next(work: OwnWork) {
    if (this.#isOver) return
    const moment = now()
    if (this.#open.length === 0 && moment - this.#idleSince >= NOTABLE_MS)
      this.#startOwn(this.#work)?.end(undefined, moment)
    this.#work = work
    this.#idleSince = moment
  }

  /** Someone gave an answer, so nothing that is still running has to */
  answered() {
    if (this.#isOver || this.#open.length === 0) return
    for (const step of this.#open.splice(0).toReversed()) step.endWithAnswer()
    this.#idleSince = now()
  }

  /** When no function of the app threw this error, the work of Fastify between them did */
  failed(thrown: unknown) {
    const error = failureOf(thrown)
    if (this.#isOver) return this.#failLate(error)
    if (this.#errors.includes(error)) return
    const steps = this.#open.length > 0 ? this.#open.splice(0) : [this.#startRejecting(error)]
    this.#work = WORK.write
    this.#idleSince = now()
    for (const step of steps.toReversed()) if (step) this.#fail(step, error, this.#idleSince)
  }

  /** Nobody waits for the answer anymore, but an error of the app is still one */
  #failLate(error: unknown) {
    if (!this.#cut || error === undefined || this.#errors.includes(error)) return
    this.#errors.push(error)
    this.#cut.failLate(withoutInput(error))
  }

  #startOwn(work: OwnWork) {
    return this.#startBeside({ ...work, startedAt: this.#idleSince })
  }

  #startRejecting(error: unknown) {
    const part = partOf(error)
    return this.#startOwn(part ? { ...this.#work, name: `validate ${part}` } : this.#work)
  }

  #fail(step: Step, thrown: unknown, endedAt: number) {
    this.#errors.push(thrown)
    const error = withoutInput(thrown)
    if (this.#isOver) return step.end(error, endedAt)
    failWithResponse(this.#reply.raw, (answeredWith) => step.end(error, endedAt, answeredWith))
  }
}

const states = new WeakMap<Request, RequestState>()

/** Nothing outside a request that is traced */
export const stateOf = (request: Request | undefined) => (request ? states.get(request) : undefined)

/**
 * Every answer passes `reply.send()`, also what a function returns, and so does an error that no function of the app handles.
 * Hooks see the same, but an app that has one for its answers works in another way: `send()` no longer throws what it refuses, and the app may catch that.
 */
function watchAnswers(reply: Reply, state: RequestState) {
  const { send } = reply
  Object.defineProperty(reply, 'send', {
    value: function (this: Reply, payload: unknown) {
      // Fastify only writes to its log that the request has an answer already
      if (reply.sent) return send.call(this, payload)
      safely(() => {
        if (payload instanceof Error) state.failed(payload)
        else state.answered()
        watchStream(payload)
        state.next(WORK.write)
      })
      try {
        return send.call(this, payload)
      } finally {
        safely(() => state.next(WORK.write))
      }
    },
    configurable: true,
    writable: true,
  })
}

/** `app.inject()` runs a request inside another one, which has to keep its own route */
const received = new WeakMap<RPCMetadata, IncomingMessage>()

function nameRequest(context: Context, { raw, routeOptions }: Request) {
  const metadata = getRPCMetadata(context)
  if (!metadata) return
  const first = received.get(metadata)
  if (!first) received.set(metadata, raw)
  if ((first ?? raw) === raw && routeOptions.url) setRoute(routeOptions.url)
}

export function follow(request: Request, reply: Reply) {
  const context = contexts.active()
  if (!trace.getSpan(context)) return
  const state = new RequestState(reply, context)
  states.set(request, state)
  nameRequest(context, request)
  watchAnswers(reply, state)
  whenAnswered(reply.raw, () => safely(() => state.finish()))
}

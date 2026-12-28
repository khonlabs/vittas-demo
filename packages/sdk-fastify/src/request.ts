import type { Context } from '@opentelemetry/api'
import {
  contexts,
  failWithResponse,
  NOTABLE_MS,
  now,
  startStep,
  type Step,
  type StepOptions,
} from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import type { Reply, Request } from './fastify'

type OwnWork = Pick<StepOptions, 'name' | 'layer' | 'native'>

/** What Fastify does itself between the functions of the app */
export const WORK = {
  read: { name: 'read request', layer: 'pipe', native: 'router' },
  parse: { name: 'parse body', layer: 'pipe', native: 'content type parser' },
  validate: { name: 'validate request', layer: 'pipe', native: NATIVE.fastify.pipe },
  handle: { name: 'run handler', layer: 'handler', native: NATIVE.fastify.handler },
  write: { name: 'write response', layer: 'request', native: 'serializer' },
} satisfies Record<string, OwnWork>

/** Fastify leaves on the error which part of the request it did not accept */
const partOf = (error: unknown) =>
  error instanceof Error && 'validationContext' in error ? String(error.validationContext) : undefined

/** One request, from its first hook until the answer is sent */
export class RequestState {
  readonly #reply: Reply
  /** Around the hooks and the handler. Fastify calls some of them from inside others, but they come after one another. */
  readonly #context: Context
  /** Functions of the app that are working, with the innermost last */
  readonly #open: Step[] = []
  /** Fastify shows an error to its hooks after the function that threw it has already told */
  readonly #errors = new Set<unknown>()
  #work: OwnWork = WORK.read
  /** When the last function of the app was done, which is when Fastify went on with its own work */
  #idleSince = now()

  constructor(reply: Reply) {
    this.#reply = reply
    this.#context = contexts.active()
  }

  /** A hook or handler. Returns nothing outside a request that is traced. */
  start(options: StepOptions) {
    return this.#opened(contexts.with(this.#context, () => startStep(options)))
  }

  /** Something that the running function asked Fastify for */
  startInside(options: StepOptions) {
    return this.#opened(startStep(options))
  }

  #opened(step: Step | undefined) {
    if (step) this.#open.push(step)
    return step
  }

  end(step: Step, error?: unknown) {
    const position = this.#open.indexOf(step)
    // It has already ended, because it answered the request before it was done
    if (position === -1) return
    this.#open.splice(position)
    this.#idleSince = now()
    if (error === undefined) step.end()
    else this.#fail(step, error)
  }

  /** Fastify is done with one kind of work and goes on with another, after the hooks in between */
  next(work: OwnWork) {
    if (now() - this.#idleSince >= NOTABLE_MS) this.#ownStep()?.end()
    this.#work = work
    this.#idleSince = now()
  }

  /** Someone gave an answer, so nothing that is still running has to */
  answered() {
    if (this.#open.length === 0) return
    for (const step of this.#open.splice(0).toReversed()) step.endWithAnswer()
    this.#idleSince = now()
  }

  /** When no function of the app threw this error, the work of Fastify between them did */
  failed(error: unknown) {
    if (this.#errors.has(error)) return
    const steps = this.#open.length > 0 ? this.#open.splice(0) : [this.#ownStep(partOf(error))]
    for (const step of steps.toReversed()) if (step) this.#fail(step, error)
    this.#idleSince = now()
  }

  #ownStep(part?: string) {
    const { name, ...work } = this.#work
    return contexts.with(this.#context, () =>
      startStep({
        ...work,
        name: part ? `validate ${part}` : name,
        startedAt: this.#idleSince,
      }),
    )
  }

  #fail(step: Step, error: unknown) {
    this.#errors.add(error)
    const endedAt = now()
    failWithResponse(this.#reply.raw, (answeredWith) => step.end(error, endedAt, answeredWith))
  }
}

const states = new WeakMap<Request, RequestState>()

export const stateOf = (request: Request) => states.get(request)

export function follow(request: Request, reply: Reply) {
  states.set(request, new RequestState(reply))
}

import {
  type Attributes,
  type Context,
  createContextKey,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  trace,
} from '@opentelemetry/api'
import { getRPCMetadata } from '@opentelemetry/core'
import { FW, type Layer } from '@vittas/semantics'
import { CALLER_LEFT, saysCallerLeftIn } from './caller-left'
import { epochOf, now } from './clock'
import { contexts } from './contexts'
import { recordFailure, statusInJob } from './failure'
import { aside, getRuntime, type Runtime } from './runtime'
import { reportMistake, safely } from './safely'
import { contextAfter, enclosing, settle, StepContext } from './step-context'

export type StepOptions = {
  name: string
  layer: Layer
  /** What the framework calls this step */
  native: string
  attributes?: Attributes
  /**
   * Only when the layer does not say it. A step that puts work in a queue is `PRODUCER`, because nobody waits for that work.
   * A job is `CONSUMER` unless the sender waits for its answer, which makes it `SERVER`.
   */
  kind?: SpanKind
  /** Ending faster than this, without failing and without other spans inside, is not interesting and is not sent */
  notableMs?: number
  /** From `now()`, for work that is known only after it was done */
  startedAt?: number
  /** Its failure is one of the whole request, whose answer does not say so. GraphQL puts errors into an answer with status 200. */
  failsEntry?: boolean
}

const KINDS: Partial<Record<Layer, SpanKind>> = { job: SpanKind.CONSUMER, db: SpanKind.CLIENT }

/** Work that ends faster than this and calls nothing else does not help explain a slow request */
export const NOTABLE_MS = 1

/**
 * A loop that calls itself, such as polling with `setTimeout`, puts every round inside the one before it.
 * Without an end, the first request that started it would keep every round in memory for as long as the app runs.
 */
const MAX_DEPTH = 100

/** Work that an ended step has left behind belongs to it for this long */
const MAX_LEFTOVER_MS = 60_000

/** Enough for calls that are made together and waited for later. A step that runs as long as the app must not remember every call. */
const MAX_FORGETS = 1_000

/** Something from outside the SDK calls this when it starts, such as a span, so the step around it has to be sent too */
export function keepEnclosing(parent: Context) {
  const step = enclosing(parent)
  // The context can be one that a library made. That of `@elysiajs/opentelemetry` returns a span for every key that it is asked for.
  if (step && 'keep' in step) step.keep()
}

/** One framework step that a request passes through */
export class Step {
  readonly depth: number
  /** The job that this step belongs to. A request is not a step, so it has none. */
  readonly job: Step | undefined
  readonly context: Context
  readonly #startedAt: number
  /** The same moment as epoch ms. The end is counted from here, so that both have the same clock. */
  #startTime = 0
  readonly #options: StepOptions
  readonly #parent: Context
  readonly #runtime: Runtime
  #span: Span | undefined
  /** 0 means it will certainly be sent */
  #notableMs: number
  #endedAt: number | undefined
  #forgets: Set<() => void> | undefined

  constructor(options: StepOptions, parent: Context, runtime: Runtime) {
    const around = enclosing(parent)
    this.#parent = settle(parent)
    this.depth = (around?.depth ?? 0) + 1
    this.job = options.layer === 'job' ? this : around?.job
    this.context = new StepContext(this, this.#parent)
    this.#options = options
    this.#startedAt = options.startedAt ?? now()
    this.#runtime = runtime
    this.#notableMs = options.notableMs ?? 0
    if (this.#notableMs) return
    around?.keep()
    this.#span = aside(() => this.#startSpan())
  }

  /** Most steps with `notableMs` are never sent, so the span is made when something first needs it */
  get span() {
    return (this.#span ??= aside(() => this.#startSpan()))
  }

  #startSpan() {
    const { name, layer, native, attributes, kind = KINDS[layer] ?? SpanKind.INTERNAL } = this.#options
    this.#startTime = epochOf(this.#startedAt)
    return this.#runtime.tracer.startSpan(
      name,
      {
        startTime: this.#startTime,
        kind,
        attributes: {
          ...attributes,
          [FW.name]: this.#runtime.framework,
          [FW.layer]: layer,
          [FW.native]: native,
        },
      },
      this.#parent,
    )
  }

  /** Spans created in `fn`, including async work that follows, go under this step */
  run<T>(fn: () => T): T {
    return contexts.call(this.context, fn, undefined, [])
  }

  /** The context of what comes next, so the next step is a sibling and not a child */
  get after() {
    return contextAfter(this, this.#parent)
  }

  /** Leaves this step before calling `fn` */
  exit<T>(fn: () => T): T {
    return contexts.with(this.after, fn)
  }

  /** Adds what the framework tells only after the step has started */
  describe({ name, attributes }: Partial<Pick<StepOptions, 'name' | 'attributes'>>) {
    if (name) this.span.updateName(name)
    if (attributes) this.span.setAttributes(attributes)
  }

  /** An answer often comes after the step that failed, so `answeredWith` may only be known once `endedAt` has passed */
  end(error?: unknown, endedAt = now(), answeredWith?: number) {
    if (this.#endedAt !== undefined) return
    if (error !== undefined) safely(() => this.#fail(error, answeredWith))
    try {
      this.#endedAt = endedAt
      if (!this.#notableMs) this.#endSpan(endedAt)
      else if (error !== undefined || endedAt - this.#startedAt >= this.#notableMs) this.keep()
      if (this.#forgets) for (const forget of this.#forgets) forget()
    } catch (mistake) {
      reportMistake(mistake)
    }
  }

  #fail(error: unknown, answeredWith: number | undefined) {
    const { failsEntry } = this.#options
    // What GraphQL answers is all that its caller gets, also when it comes over a WebSocket and is a job
    const isJob = this.job === this && failsEntry === undefined
    const left = saysCallerLeftIn(this.context, error) ? CALLER_LEFT : undefined
    recordFailure(this.span, error, left ?? answeredWith ?? (isJob ? statusInJob(error) : undefined))
    const entry = failsEntry ? entrySpanIn(this.context) : undefined
    if (entry) recordFailure(entry, error, left)
  }

  /** Calls `forget` when this step is over, for a call inside it that nobody has waited for by then. Returns how to cancel that. */
  whenOver(forget: () => void) {
    const forgets = (this.#forgets ??= new Set())
    if (forgets.size === MAX_FORGETS) {
      const [oldest] = forgets
      forgets.delete(oldest!)
      oldest!()
    }
    forgets.add(forget)
    return () => void forgets.delete(forget)
  }

  /** Whether what runs now belongs to another request or job than this step */
  get isElsewhere() {
    const entry = entrySpanIn(contexts.active())
    return entry !== undefined && entry !== entrySpanIn(this.context)
  }

  get isOver() {
    return this.#endedAt !== undefined
  }

  /** A timer that this step has started can run for as long as the app does, and at some point it has nothing to do with this step anymore */
  get isLongOver() {
    return this.#endedAt !== undefined && now() - this.#endedAt > MAX_LEFTOVER_MS
  }

  /** Who answered the request is worth knowing, however fast it was */
  endWithAnswer() {
    if (this.#endedAt !== undefined) return
    this.keep()
    this.end()
  }

  /** For an error of its function after the caller had left, which is when this step ended. A span that was sent can't take it anymore. */
  failLate(error: unknown) {
    if (this.#endedAt === undefined || saysCallerLeftIn(this.context, error)) return
    const options = {
      ...this.#options,
      name: `${this.#options.name} after the caller left`,
      startedAt: this.#endedAt,
    }
    new Step(options, this.#parent, this.#runtime).end(error)
  }

  /** The step may already have ended when work it left behind starts, so close it with the real end time */
  keep() {
    if (!this.#notableMs) return
    this.#notableMs = 0
    keepEnclosing(this.#parent)
    if (this.#endedAt !== undefined) this.#endSpan(this.#endedAt)
  }

  #endSpan(endedAt: number) {
    // Asking for the span can be what makes it, with its start
    const { span } = this
    aside(() => span.end(this.#startTime + endedAt - this.#startedAt))
  }
}

/** Ends a step that failed, once it is known what the caller got for it */
export type EndFailed = (answeredWith?: number) => void

/** Without a trace this is not inside a request, so the caller runs unmeasured */
export function startStep(options: StepOptions): Step | undefined {
  const runtime = getRuntime()
  if (!runtime) return undefined
  const parent = contexts.active()
  const around = enclosing(parent)
  if (around ? around.depth === MAX_DEPTH || around.isLongOver : !trace.getSpan(parent)) return undefined
  return safely(() => new Step(options, parent, runtime))
}

export type JobOptions = Omit<StepOptions, 'layer'> & {
  /** The work that asked for this job, read from the message with `receiveContext` */
  parent?: Context
}

/** A background job starts its own trace, even when it is started from a request, unless it says who asked for it */
export function startJob({ parent = ROOT_CONTEXT, ...options }: JobOptions): Step | undefined {
  const runtime = getRuntime()
  return runtime && safely(() => new Step({ ...options, layer: 'job' }, parent, runtime))
}

const ENTRY = createContextKey('vittas.entry')

/** Lets steps find the span of their request where the metadata of `node:http` is not there */
export const withEntry = (inside: Context, span: Span) => inside.setValue(ENTRY, span)

/** The request or job that a step belongs to */
const entrySpanIn = (inside: Context) =>
  enclosing(inside)?.job?.span ?? (inside.getValue(ENTRY) as Span | undefined) ?? getRPCMetadata(inside)?.span

/** For a request that only a later step can name, such as a GraphQL query. A request with a route keeps the name of its route. */
export const describeEntry = ({ name, attributes }: { name: string; attributes: Attributes }) =>
  safely(() => entrySpanIn(contexts.active())?.updateName(name).setAttributes(attributes))

/**
 * For work that fails without a status that says so, such as a message.
 * The current step comes first, because it is closer to where the error happened.
 */
export const failEntry = (error: unknown, answeredWith?: number) =>
  safely(() => {
    const active = contexts.active()
    for (const span of [trace.getSpan(active), entrySpanIn(active)])
      if (span) recordFailure(span, error, answeredWith)
  })

/** What a call can be timed with. Besides a step, a framework may have one function that is made of several steps. */
export type Timed = { run<T>(fn: () => T): T; end(error?: unknown, endedAt?: number): void }

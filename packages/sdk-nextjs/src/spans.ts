import {
  type Attributes,
  type Context,
  type ContextManager,
  INVALID_SPAN_CONTEXT,
  type Span,
  type SpanContext,
  type SpanOptions,
  trace,
  type Tracer,
  type TracerProvider,
} from '@opentelemetry/api'
import { contexts, currentExchange, endWithResponse, offer, safely, startStep, type Step } from '@vittas/sdk'
import { describeSpan } from './describe'
import { rememberHandler, rememberRequest } from './request-errors'

/** A span of Next.js as a step. Next.js says how it went through the span. */
function startSpanStep(name: string, attributes: Attributes = {}, version = '') {
  if (attributes['next.span_type'] === 'BaseServer.handleRequest') rememberRequest()
  const response = currentExchange()?.response
  if (!response) return undefined
  const options = describeSpan({ name, attributes, version })
  const step = options && startStep(options)
  if (!step) return undefined
  // Next.js does not end every span, so the step is over with its request at the latest
  endWithResponse(response, step)
  if (options.layer === 'handler') rememberHandler(step)
  return step
}

/** What Next.js gets where no one else collects its spans. Only the step in it is sent. */
class StepSpan implements Span {
  readonly #step: Step | undefined
  /** Where the work of this span belongs */
  readonly context: Context
  #error: unknown
  #isOver = false

  constructor(step: Step | undefined) {
    this.#step = step
    this.context = step?.context ?? contexts.active()
  }

  spanContext(): SpanContext {
    return trace.getSpanContext(this.context) ?? INVALID_SPAN_CONTEXT
  }

  recordException(error: unknown) {
    this.#error = error
  }

  end() {
    if (this.#isOver) return
    this.#isOver = true
    this.#step?.end(this.#error)
  }

  /** Next.js only ends a span that says yes */
  isRecording() {
    return !this.#isOver
  }

  setAttribute() {
    return this
  }
  setAttributes() {
    return this
  }
  addEvent() {
    return this
  }
  addLink() {
    return this
  }
  addLinks() {
    return this
  }
  setStatus() {
    return this
  }
  updateName() {
    return this
  }
}

type StartActive = [options: SpanOptions, context: Context, work: (span: Span) => unknown]

/** The options and the context can be left out */
const readArguments = (args: unknown[]) => ({
  options: (args.length > 1 ? args[0] : {}) as StartActive[0],
  work: args.at(-1) as StartActive[2],
})

/** Used when the app has no OpenTelemetry of its own */
class StepTracer implements Tracer {
  readonly #version: string | undefined

  constructor(version: string | undefined) {
    this.#version = version
  }

  startSpan(name: string, { attributes }: SpanOptions = {}) {
    return new StepSpan(safely(() => startSpanStep(name, attributes, this.#version)))
  }

  startActiveSpan(name: string, ...args: unknown[]) {
    const { options, work } = readArguments(args)
    const span = this.startSpan(name, options)
    // Called right here, because an error lists the functions around it and people read that in their terminal
    return contexts.call(span.context, work, undefined, [span]) as never
  }
}

/** Steps of spans that Next.js has started but not entered yet */
const waiting = new WeakMap<Span, Step>()

/** Hears how a span of the app went. The span stays the same object, because tools such as Sentry look it up. */
function listen(span: Span, step: Step) {
  const { recordException, end } = span
  let failure: unknown
  span.recordException = (error, time) => {
    failure = error
    recordException.call(span, error, time)
  }
  span.end = (time) => {
    step.end(failure)
    end.call(span, time)
  }
}

/** Used when the app sends its own spans. They stay as they are, and each one that matters gets a step beside it. */
class ListeningTracer implements Tracer {
  readonly #tracer: Tracer
  readonly #version: string | undefined

  constructor(tracer: Tracer, version: string | undefined) {
    this.#tracer = tracer
    this.#version = version
  }

  startSpan(name: string, options?: SpanOptions, context?: Context) {
    const span = this.#tracer.startSpan(name, options, context)
    safely(() => {
      const step = this.#startStep(name, options, span)
      if (step) waiting.set(span, step)
    })
    return span
  }

  startActiveSpan(name: string, ...args: unknown[]) {
    const { options, work } = readArguments(args)
    const start = this.#tracer.startActiveSpan.bind(this.#tracer) as (...args: unknown[]) => never
    return start(name, ...args.slice(0, -1), (span: Span) => {
      const step = safely(() => this.#startStep(name, options, span))
      return step ? contexts.call(step.context, work, undefined, [span]) : work(span)
    })
  }

  #startStep(name: string, options: SpanOptions | undefined, span: Span) {
    const step = startSpanStep(name, options?.attributes, this.#version)
    if (step) listen(span, step)
    return step
  }
}

/** Next.js renders a page inside a span that it has started before, and only the context manager of the app hears about it */
function enterWithApp(manager: ContextManager) {
  const enter = manager.with.bind(manager) as (...args: unknown[]) => unknown
  manager.with = ((context: Context, ...args: unknown[]) => {
    const span = trace.getSpan(context)
    const step = span && waiting.get(span)
    if (!step) return enter(context, ...args)
    waiting.delete(span)
    return step.run(() => enter(context, ...args))
  }) as ContextManager['with']
}

/**
 * Next.js enters its own spans, and ours belong in their place.
 * After the proxy it also reads back from the headers which request it is in. That context has nothing else, but it is still in that request.
 */
function placeOf(context: Context) {
  const span = trace.getSpan(context)
  if (span instanceof StepSpan) return span.context
  const { isRemote, spanId } = span?.spanContext() ?? {}
  if (!isRemote) return context
  // The proxy of the app may have put another trace there, for the services that it calls
  const { traceparent } = currentExchange()?.request.headers ?? {}
  return String(traceparent).includes(spanId!) ? contexts.active() : context
}

function enterSteps(manager: ContextManager) {
  const enter = manager.with.bind(manager) as (...args: unknown[]) => unknown
  manager.with = ((context: Context, ...args: unknown[]) =>
    enter(placeOf(context), ...args)) as ContextManager['with']
}

const isNext = (name: string) => name === 'next.js'

type Registry = { trace?: TracerProvider & { [KEY]?: true }; context?: ContextManager }

/** `next dev` loads `instrumentation.ts` again when it changes */
const KEY = Symbol.for('vittas.nextjs')
const readRegistry = () =>
  (globalThis as Record<symbol, unknown>)[Symbol.for('opentelemetry.js.api.1')] as Registry | undefined

/**
 * Turns the spans of Next.js into steps. Next.js puts a copy of its own tracer into many files of an app,
 * but all of them ask the one place where OpenTelemetry keeps its provider.
 */
export function traceSpans() {
  const isOfApp = Boolean(readRegistry()?.trace)
  offer()
  const { trace: provider, context: manager } = readRegistry() ?? {}
  if (!provider || provider[KEY]) return
  provider[KEY] = true
  const getTracer = provider.getTracer.bind(provider)
  provider.getTracer = (name, version, options) => {
    if (!isNext(name)) return getTracer(name, version, options)
    return isOfApp ? new ListeningTracer(getTracer(name, version, options), version) : new StepTracer(version)
  }
  if (manager) (isOfApp ? enterWithApp : enterSteps)(manager)
}

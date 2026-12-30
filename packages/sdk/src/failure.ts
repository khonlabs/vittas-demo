import { type Span, type SpanContext, SpanStatusCode } from '@opentelemetry/api'
import type { ReadableSpan } from '@opentelemetry/sdk-trace'
import { FW } from '@vittas/semantics'
import { cleanErrorMessage, framesIn, MAX_STACK_LENGTH, withoutFrames } from './error-text'
import { invalidFields } from './invalid'
import { aside, getRuntime } from './runtime'
import { safely } from './safely'

/** An error can be inside another one, and that one inside itself, which must not hang */
const MAX_CAUSES = 5

/** Any field of an error can be a getter that throws, or hold something else than its name says */
function readField(thrown: object, field: string): unknown {
  try {
    return (thrown as Record<string, unknown>)[field]
  } catch {
    return undefined
  }
}

type State = {
  /** The step that each error was last recorded in. The same one passes through several steps of a trace but is a single event. */
  recordedIn: WeakMap<object, SpanContext>
  /** The same for a copy of an error, by its trace and its digest. The oldest is forgotten first. */
  recordedDigests: Set<string>
  /** What still has to be read before a span can be sent */
  unread: WeakMap<object, (() => void)[]>
}

/** An app can have several copies of the SDK, because a bundler puts one into each of its files. A copy sends what another one has recorded. */
const KEY = Symbol.for('vittas.failures')
const shared = globalThis as { [KEY]?: State }
const { recordedIn, recordedDigests, unread } = (shared[KEY] ??= {
  recordedIn: new WeakMap(),
  recordedDigests: new Set(),
  unread: new WeakMap(),
})

/** A copy comes right after its error, while the same page is made */
const MAX_DIGESTS = 1_000

const asStatus = (value: unknown) =>
  typeof value === 'number' && value >= 100 && value < 600 ? value : undefined

const ask = (thrown: object, method: string) => {
  const answer = readField(thrown, method)
  return typeof answer === 'function' ? (answer.call(thrown) as unknown) : undefined
}

/** What `RpcException` and `WsException` of NestJS were made with: what to tell the caller, or the error that the app ran into */
const contentOf = (thrown: object) => ask(thrown, 'getError')

/** How a job of BullMQ says that it goes on later */
const PUT_OFF = /^bullmq:(?:movedTo|rateLimitExceeded)/

/** The digests with which `redirect()`, `notFound()` and Next.js itself leave a component. An app can give its own errors a digest too. */
const NEXT_SIGNAL =
  /^(?:NEXT_|DYNAMIC_SERVER_USAGE|BAILOUT_TO_CLIENT_SIDE_RENDERING|HANGING_PROMISE_REJECTION|INSTANT_VALIDATION_ERROR)/

/**
 * Errors that are part of how the app works, over protocols without a status:
 * `RpcException`, `WsException` and `GraphQLError` tell the caller what is wrong, unless they wrap an error nobody expected.
 */
function isExpected(thrown: object): boolean {
  let innermost = thrown
  for (let depth = 0; depth < MAX_CAUSES; depth++) {
    const content = contentOf(innermost)
    if (content === undefined) break
    if (!(content instanceof Error)) return true
    innermost = content
  }
  if (!(innermost instanceof Error)) return false
  const digest = readField(innermost, 'digest')
  if (typeof digest === 'string' && NEXT_SIGNAL.test(digest)) return true
  if (readField(innermost, 'name') === 'GraphQLError') return !readField(innermost, 'originalError')
  return PUT_OFF.test(String(readField(innermost, 'message')))
}

/** A status sent to the caller on purpose, such as NotFoundException in NestJS or `throw status(404)` in Elysia */
function intendedStatus(thrown: unknown) {
  if (typeof thrown !== 'object' || thrown === null) return undefined
  // Errors of HTTP clients carry the status of the other service, not of this request
  if ('config' in thrown || 'request' in thrown) return undefined
  const framework = getRuntime()?.framework
  // It answers every other error with 500, whatever its fields say
  if (framework === 'nextjs') return isExpected(thrown) ? 400 : undefined
  const getStatus = readField(thrown, 'getStatus')
  if (typeof getStatus === 'function') return asStatus(getStatus.call(thrown))
  if (isExpected(thrown)) return 400
  // Clients of other services, such as the one of OpenAI, keep what they got in `status`. NestJS answers such an error with 500.
  const isIgnored = thrown instanceof Error && framework === 'nestjs'
  const status = readField(thrown, 'statusCode') ?? (isIgnored ? undefined : readField(thrown, 'status'))
  // `status(404)` in Elysia is not an Error, and `code` on an Error is a library code, such as 112 from MongoDB
  return asStatus(status ?? (thrown instanceof Error ? undefined : readField(thrown, 'code')))
}

/** `getStatus()` belongs to the app and may want arguments, and a Proxy can refuse every question */
function statusOf(thrown: unknown) {
  try {
    return intendedStatus(thrown)
  } catch {
    return undefined
  }
}

/** Nobody gets a status from a job, so the one of an error such as `NotFoundException` does not say that the app expected it */
export function statusInJob(thrown: unknown) {
  try {
    return typeof thrown === 'object' && thrown !== null && isExpected(thrown) ? 400 : 500
  } catch {
    return 500
  }
}

/** Where Sequelize keeps the error of the driver. Others use the field for something else, which is not an error. */
function originalOf(error: Error) {
  const original = readField(error, 'original')
  return original instanceof Error ? original : undefined
}

/**
 * When several addresses cannot be reached, Node.js combines them in an AggregateError without a message.
 * The exceptions of nestjs-zod only say that something is not valid, and keep the error that says what.
 */
const causeOf = (error: Error) =>
  error instanceof AggregateError && !error.message
    ? (readField(error, 'errors') as unknown[] | undefined)?.[0]
    : (readField(error, 'cause') ?? originalOf(error) ?? contentOf(error) ?? ask(error, 'getZodError'))

type Chain = [root: Error, ...Error[]]

/** From the root cause out to the error that the app sees */
function causeChain(error: Error) {
  const chain = [error]
  for (
    let cause = causeOf(error);
    cause instanceof Error && !chain.includes(cause) && chain.length < MAX_CAUSES;
    cause = causeOf(cause)
  ) {
    chain.unshift(cause)
  }
  return chain as Chain
}

const typeOf = (error: Error) => {
  const code = readField(error, 'code')
  if (typeof code === 'string' && code) return code
  const name = readField(error, 'name')
  // A class that extends Error without setting `name` is still called Error
  const type = name === 'Error' ? (readField(error, 'constructor') as { name?: unknown })?.name : name
  return typeof type === 'string' && type ? type : 'Error'
}

const invalidIn = (error: Error) => safely(() => invalidFields((field) => readField(error, field)))

/** Validators quote what the caller sent in their messages, so the fields and rules take their place */
const messageOf = (error: Error) => {
  const invalid = invalidIn(error)
  if (invalid) return `Invalid input at ${invalid.replaceAll('\n', ', ')}`
  const message = readField(error, 'message')
  return typeof message === 'string' ? cleanErrorMessage(message) : ''
}

/** What a caller sent can be in a message, also lines that look like frames. A message that changed later is not in the stack. */
function withoutMessage(stack: string, message: unknown) {
  if (typeof message !== 'string' || !message) return stack
  const start = stack.indexOf(message)
  return start === -1 ? stack : stack.slice(start + message.length)
}

/** `Error.prepareStackTrace` lets a library turn the stack into anything */
function framesOf(error: Error) {
  const stack = readField(error, 'stack')
  if (typeof stack !== 'string') return []
  const frames = framesIn(withoutMessage(stack, readField(error, 'message')))
  return safely(() => getRuntime()?.rules?.originalFrames?.(frames)) ?? frames
}

/** Describes the root cause instead of the error wrapped around it, such as `fetch failed`, which says nothing */
const describeRoot = ([root]: Chain) => ({
  'exception.type': typeOf(root),
  'exception.message': messageOf(root),
})

type Root = ReturnType<typeof describeRoot>

/** The stack continues to the app's code, because the root cause is often in a library without any app frames */
const stackOf = (chain: Chain, { 'exception.type': type, 'exception.message': message }: Root) => ({
  'exception.stacktrace': [`${type}: ${withoutFrames(message)}`, ...chain.flatMap(framesOf)]
    .join('\n')
    .slice(0, MAX_STACK_LENGTH),
})

export function exceptionOf(error: Error) {
  const chain = causeChain(error)
  const root = describeRoot(chain)
  return { ...root, ...stackOf(chain, root) }
}

export const hasUnreadStack = (span: ReadableSpan) => unread.has(span)

export function readStacks(span: ReadableSpan) {
  for (const read of unread.get(span) ?? []) safely(read)
  unread.delete(span)
}

/**
 * Records an error on a span, for now without its stack. The text of a stack has the message in it and is made when someone first reads it.
 * Reading it here would keep what the app adds to the message after this out of its own log, as in `error.message = `Order 5: ${error.message}``.
 */
function addException(span: Span, error: Error) {
  if (!span.isRecording()) return
  const chain = causeChain(error)
  const root = describeRoot(chain)
  aside(() => span.addEvent('exception', root))
  const { attributes } = (span as Span & ReadableSpan).events.at(-1)!
  const reads = unread.get(span) ?? []
  reads.push(() => Object.assign(attributes!, stackOf(chain, root)))
  unread.set(span, reads)
}

/** Enough to find the place in the code */
const MAX_FIELDS = 10

function fieldsOf(thrown: unknown) {
  try {
    return Object.keys(thrown as object).slice(0, MAX_FIELDS)
  } catch {
    return []
  }
}

/** The values in an unknown object may be data of a user, so only the names of its fields are sent */
function describeThrown(thrown: unknown) {
  if (typeof thrown === 'string') return thrown
  const status = statusOf(thrown)
  if (status) return `HTTP ${status}`
  return ['Something that is not an Error was thrown', ...fieldsOf(thrown)].join(', ')
}

/** What is thrown does not have to be an Error. Only an Error knows where it was made, and a stack from here would show the code of the SDK. */
const toError = (thrown: unknown) =>
  thrown instanceof Error ? thrown : Object.assign(new Error(describeThrown(thrown)), { stack: '' })

const setFailed = (span: Span, error: Error) =>
  span.setStatus({ code: SpanStatusCode.ERROR, message: messageOf(causeChain(error)[0]) })

/**
 * React gives the page a copy of an error in a server component, without its message and its stack, but with the same digest.
 * Next.js can add a number of its own to that, as in `1214225044@E7`. Returns whether the error or a copy of it was here before.
 */
function isCopy(thrown: unknown, traceId: string) {
  const digest = thrown instanceof Error ? readField(thrown, 'digest') : undefined
  if (typeof digest !== 'string') return false
  const key = `${traceId} ${digest.split('@', 1)[0]}`
  if (recordedDigests.has(key)) return true
  if (recordedDigests.size === MAX_DIGESTS) recordedDigests.delete(recordedDigests.values().next().value!)
  recordedDigests.add(key)
  return false
}

/** Records an error, unless another step of the trace has it already. The step does not have to fail because of it. */
export function recordException(span: Span, thrown: unknown, error = toError(thrown)) {
  const step = span.spanContext()
  // An object that is not an Error becomes a new one at every step, so remember what was thrown
  const event = typeof thrown === 'object' && thrown !== null ? thrown : error
  if (!span.isRecording()) return
  const isKnown = recordedIn.get(event)?.traceId === step.traceId
  if (!isKnown) recordedIn.set(event, step)
  // Asked in any case, because Next.js only gives an error its digest after a step has recorded it
  if (isCopy(thrown, step.traceId) || isKnown) return
  addException(span, error)
}

/**
 * Rejecting a request with 4xx means the app works correctly, so it only says who rejected it and does not count as an error.
 * `answeredWith` is the status that the caller got, for frameworks that tell. It says more than the error does.
 */
export function recordFailure(span: Span, thrown: unknown, answeredWith?: number) {
  // A step that is over can't take it anymore, and one around it still has to
  if (!span.isRecording()) return
  const status = answeredWith ?? statusOf(thrown)
  const error = toError(thrown)
  span.setAttribute('error.type', thrown instanceof Error ? typeOf(thrown) : (status?.toString() ?? 'Error'))
  // Also when it counts as an error, because a step often ends before anyone knows what the caller gets
  const invalid = causeChain(error).map(invalidIn).find(Boolean)
  if (invalid) span.setAttribute(FW.invalid, invalid)
  if ((status ?? 500) < 500) return
  setFailed(span, error)
  recordException(span, thrown, error)
}

/** The step that threw this, if there was one */
export const stepThatThrew = (thrown: unknown) =>
  typeof thrown === 'object' && thrown !== null ? recordedIn.get(thrown) : undefined

/** An error that no code caught. A step it passed through may have recorded it, but could not know how it would end, so it is recorded again. */
export function recordEscaped(span: Span, thrown: unknown) {
  const error = toError(thrown)
  span.setAttribute('error.type', typeOf(error))
  setFailed(span, error)
  addException(span, error)
}

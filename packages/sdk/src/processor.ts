import { clearTimeout, setTimeout } from 'node:timers'
import type { Attributes, Context, HrTime, Span as ApiSpan } from '@opentelemetry/api'
import { getRPCMetadata, millisToHrTime } from '@opentelemetry/core'
import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace'
import { FW } from '@vittas/semantics'
import type { Batches } from './batches'
import { epochOf, now } from './clock'
import { cleanErrorMessage, cleanStack } from './error-text'
import { hasUnreadStack, readStacks, recordFailure } from './failure'
import { cleanLogged } from './logged-value'
import { describeUrl, shapeOf } from './path'
import type { RequestMetadata } from './request-span'
import { SCOPE } from './runtime'
import { safely } from './safely'
import { cleanText } from './secrets'
import { describeSql } from './sql'
import { keepEnclosing } from './step'

/** What OpenTelemetry has names for can be about the caller, such as an IP, a header or a query string. Of those, only these are sent. */
const CONVENTIONS = /^(?:client|db|enduser|graphql|http|net|network|server|source|url|user|user_agent)\./
const ALLOWED = new Set([
  'db.namespace',
  'db.operation.name',
  'db.response.status_code',
  'db.system.name',
  'graphql.operation.name',
  'graphql.operation.type',
  'http.request.body.size',
  'http.request.method',
  'http.response.body.size',
  'http.response.status_code',
  'http.route',
  'server.address',
  'server.port',
  'url.scheme',
])

/** For everything together that an app or a library wrote next to one span */
const MAX_VALUES_LENGTH = 16_384

const cleanValues = (attributes: Attributes) =>
  cleanLogged(
    Object.fromEntries(
      Object.entries(attributes).filter(([key]) => ALLOWED.has(key) || !CONVENTIONS.test(key)),
    ),
    MAX_VALUES_LENGTH,
  ).value as Attributes

/** Empties an object and returns what was in it, so that what cannot be cleaned is not sent as it is */
function takeAll(attributes: Attributes) {
  const all = { ...attributes }
  for (const key of Object.keys(attributes)) delete attributes[key]
  return all
}

const INSTRUMENTATION = '@opentelemetry/instrumentation-'

const instrumentationOf = ({ instrumentationScope: { name } }: ReadableSpan) =>
  name.startsWith(INSTRUMENTATION) ? name.slice(INSTRUMENTATION.length) : undefined

/** Libraries of OpenTelemetry give each request and query the same name, such as `GET`. An app or another library chose its own. */
function describeInstrumented(span: Span, native: string, name: string | undefined) {
  span.setAttribute(FW.native, native)
  if (name) span.updateName(name)
}

function clean(span: Span) {
  const { code, message } = span.status
  if (message) span.setStatus({ code, message: cleanErrorMessage(message) })
  span.updateName(cleanText(span.name))
  const all = takeAll(span.attributes)
  span.setAttributes(cleanValues(all))
  const { 'url.full': url, 'url.path': path, 'db.query.text': sql, 'http.request.method': method } = all
  const address = typeof url === 'string' ? describeUrl(url) : undefined
  const statement = typeof sql === 'string' ? describeSql(sql, String(all['db.system.name'])) : undefined
  if (address) span.setAttribute('url.full', address.url)
  if (typeof path === 'string') span.setAttribute('url.path', shapeOf(path))
  if (statement) span.setAttribute('db.query.text', statement.text)
  const native = instrumentationOf(span)
  if (native)
    describeInstrumented(span, native, statement?.name ?? (address && `${String(method)} ${address.target}`))
}

function cleanEvents({ events }: ReadableSpan) {
  for (const { attributes = {} } of events) {
    const { 'exception.message': message, 'exception.stacktrace': stack, ...values } = takeAll(attributes)
    Object.assign(attributes, cleanValues(values), {
      ...(typeof message === 'string' && { 'exception.message': cleanErrorMessage(message) }),
      ...(typeof stack === 'string' && { 'exception.stacktrace': cleanStack(stack) }),
    })
  }
}

/** OpenTelemetry starts a span at a whole millisecond, which can be before the step around it */
const setPreciseStart = (span: ReadableSpan) => {
  const [seconds, nanos] = millisToHrTime(epochOf(now()))
  const start = span.startTime as HrTime
  start[0] = seconds
  start[1] = nanos
}

const textIn = (attributes: Attributes = {}) =>
  Object.values(attributes).reduce<number>(
    (sum, value) => (typeof value === 'string' ? sum + value.length : sum),
    0,
  )

const isOwn = (span: ReadableSpan) => span.instrumentationScope.name === SCOPE

/** How long an app may still work on an error that it caught, such as to say more in its message */
const MAX_HANDLING_MS = 1_000
/** A loop can fail thousands of times before any timer runs */
const MAX_HELD = 1_000

/** A step that failed and the steps after it, and the timer that sends them when their request does not end before */
type Held = { spans: ReadableSpan[]; timer: NodeJS.Timeout }

/** Every span that is sent passes here. Those of the app and of other libraries lose what is personal, like the steps of the SDK, which never had it. */
export class CleaningProcessor implements SpanProcessor {
  readonly #batches: Pick<Batches<ReadableSpan>, 'add'>
  /** By trace. Their errors may still change, and reading the stack of one would show in the log of the app. */
  readonly #held = new Map<string, Held>()
  #heldCount = 0

  constructor(batches: Pick<Batches<ReadableSpan>, 'add'>) {
    this.#batches = batches
  }

  onStart(span: Span, parent: Context) {
    // Its request has to be sent too, whoever answers it
    const request = getRPCMetadata(parent) as RequestMetadata | undefined
    if (request) request.isHandled = true
    if (isOwn(span)) return
    keepEnclosing(parent)
    if (!instrumentationOf(span)) return
    setPreciseStart(span)
    // The same error passes through the steps around it, which know it again
    ;(span as ApiSpan).recordException = (error) => safely(() => recordFailure(span, error))
  }

  onEnding(span: Span) {
    if (isOwn(span)) return
    safely(() => clean(span))
    safely(() => cleanEvents(span))
  }

  onEnd(span: ReadableSpan) {
    const { traceId } = span.spanContext()
    if (span.attributes[FW.layer] === 'request') {
      // The app has answered, so it is done with every error of this request
      this.#release(traceId)
      this.#send(span)
    } else if (hasUnreadStack(span) || this.#held.has(traceId)) {
      // Nothing overtakes the step that failed, so a failed job never arrives without the reason
      this.#hold(traceId, span)
    } else {
      this.#send(span)
    }
  }

  #hold(traceId: string, span: ReadableSpan) {
    const held = this.#held.get(traceId)
    if (held) held.spans.push(span)
    else {
      const timer = setTimeout(() => this.#release(traceId), MAX_HANDLING_MS).unref()
      this.#held.set(traceId, { spans: [span], timer })
    }
    this.#heldCount++
    if (this.#heldCount >= MAX_HELD) this.releaseAll()
  }

  #release(traceId: string) {
    const held = this.#held.get(traceId)
    if (!held) return
    this.#held.delete(traceId)
    this.#heldCount -= held.spans.length
    clearTimeout(held.timer)
    for (const span of held.spans) this.#send(span)
  }

  #send(span: ReadableSpan) {
    readStacks(span)
    const events = span.events.reduce((sum, { attributes }) => sum + textIn(attributes), 0)
    this.#batches.add(span, textIn(span.attributes) + events)
  }

  /** Sends everything that is held, such as when the process ends */
  releaseAll() {
    for (const traceId of this.#held.keys()) this.#release(traceId)
  }

  async forceFlush() {}

  async shutdown() {}
}

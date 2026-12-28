import {
  type Attributes,
  type Context,
  type HrTime,
  type Span as ApiSpan,
  SpanKind,
  SpanStatusCode,
} from '@opentelemetry/api'
import { millisToHrTime } from '@opentelemetry/core'
import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace'
import { FW } from '@vittas/semantics'
import type { Batches } from './batches'
import { epochOf, now } from './clock'
import { cleanErrorMessage } from './error-text'
import { recordFailure } from './failure'
import { shapeOf } from './path'
import { safely } from './safely'
import { describeSql } from './sql'
import { keepEnclosing, SCOPE } from './step'

/** Attributes that instrumentation may send. Everything else is dropped, such as IP, user agent and query string. */
const ALLOWED = new Set([
  'db.namespace',
  'db.operation.name',
  'db.query.text',
  'db.response.status_code',
  'db.system.name',
  'error.type',
  'graphql.operation.name',
  'graphql.operation.type',
  'http.request.body.size',
  'http.request.method',
  'http.response.body.size',
  'http.response.status_code',
  'http.route',
  'server.address',
  'server.port',
  'url.full',
  'url.path',
  'url.scheme',
])

const INSTRUMENTATION = '@opentelemetry/instrumentation-'
const NATIVE_CLIENTS: Record<string, string> = {
  http: 'HTTP client',
  undici: 'fetch',
  pg: 'pg client',
}

const instrumentationOf = ({ instrumentationScope: { name } }: ReadableSpan) =>
  name.startsWith(INSTRUMENTATION) ? name.slice(INSTRUMENTATION.length) : undefined

/** Requests through a proxy can have an unreadable address */
function describeUrl(full: string) {
  const url = URL.parse(full)
  if (!url) return undefined
  const path = shapeOf(url.pathname)
  return { url: url.origin + path, target: url.host + path }
}

function clean(span: Span, client: string) {
  const { code, message } = span.status
  if (message) span.setStatus({ code, message: cleanErrorMessage(message) })
  const attributes = span.attributes as Record<string, unknown>
  for (const key of Object.keys(attributes)) if (!ALLOWED.has(key)) delete attributes[key]
  const { 'url.full': url, 'url.path': path, 'db.query.text': sql } = attributes
  // Out first, so what cannot be cleaned is not sent as it is
  delete attributes['url.full']
  delete attributes['url.path']
  delete attributes['db.query.text']
  if (typeof path === 'string') span.setAttribute('url.path', shapeOf(path))
  if (typeof url === 'string') {
    const described = describeUrl(url)
    if (described) {
      span
        .setAttribute('url.full', described.url)
        .updateName(`${String(attributes['http.request.method'])} ${described.target}`)
    }
  }
  if (typeof sql === 'string') {
    const { text, name } = describeSql(sql, String(attributes['db.system.name']))
    span.setAttribute('db.query.text', text).updateName(name)
  }
  span.setAttribute(
    FW.native,
    span.kind === SpanKind.SERVER ? 'HTTP request' : (NATIVE_CLIENTS[client] ?? client),
  )
}

/** The pg instrumentation records only a combined message with the database code, such as `(code: 23505)` */
const PG_CODE = /\(code: (\w+)\)/

function recordInstrumented(span: ApiSpan, error: unknown) {
  if (typeof error !== 'string') return recordFailure(span, error)
  const code = PG_CODE.exec(error)?.[1] ?? 'Error'
  span.setAttributes({ 'db.response.status_code': code, 'error.type': code })
}

/** The real database message is in the span status */
function recordPgFailure(span: Span) {
  if (span.status.code !== SpanStatusCode.ERROR) return
  span.addEvent('exception', {
    'exception.type': span.attributes['error.type'],
    'exception.message': span.status.message,
  })
}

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

/** Gives spans from OpenTelemetry instrumentation the same shape as framework steps, without personal data */
export class CleaningProcessor implements SpanProcessor {
  readonly #batches: Pick<Batches<ReadableSpan>, 'add'>

  constructor(batches: Pick<Batches<ReadableSpan>, 'add'>) {
    this.#batches = batches
  }

  onStart(span: Span, parent: Context) {
    if (instrumentationOf(span)) {
      setPreciseStart(span)
      span.recordException = (error) => safely(() => recordInstrumented(span, error))
    }
    if (span.instrumentationScope.name !== SCOPE) keepEnclosing(parent)
  }

  onEnding(span: Span) {
    const client = instrumentationOf(span)
    if (!client) return
    safely(() => clean(span, client))
    if (client === 'pg') safely(() => recordPgFailure(span))
  }

  onEnd(span: ReadableSpan) {
    const events = span.events.reduce((sum, { attributes }) => sum + textIn(attributes), 0)
    this.#batches.add(span, textIn(span.attributes) + events)
  }

  async forceFlush() {}

  async shutdown() {}
}

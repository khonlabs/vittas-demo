import { type Attributes, type Context, SpanKind, trace } from '@opentelemetry/api'
import { contexts } from './contexts'
import { receiveContext, sendContext } from './propagation'
import { whenStarted } from './runtime'
import { safely } from './safely'
import { startStep } from './step'

/** The parts of a BullMQ job that say what it is, without its data */
type Job = {
  name?: string
  queueName?: string
  attemptsMade?: number
  /** Also counts the times that the job put itself off with `moveToDelayed` */
  attemptsStarted?: number
  timestamp?: number
  repeatJobKey?: string
  opts?: { delay?: number; telemetry?: { metadata?: string } }
}

const SYSTEM = { 'messaging.system': 'bullmq' }

/** A trace with a longer gap in the middle says little about either end, so the job gets a trace of its own */
const MAX_WAIT_MS = 60_000

export const isLongAgo = (sentAt: number) => Date.now() - sentAt > MAX_WAIT_MS

function senderOf({ opts, repeatJobKey, timestamp = Date.now() }: Job) {
  const metadata = opts?.telemetry?.metadata
  // Every run of a repeated job would continue the request that set it up once
  if (!metadata || repeatJobKey || isLongAgo(timestamp)) return undefined
  try {
    return receiveContext(JSON.parse(metadata))
  } catch {
    return undefined
  }
}

/** How long a job waited for a worker, without the delay that the app asked for. BullMQ does not say since when a later attempt has waited. */
function waitedMs({ timestamp, opts, attemptsMade = 0, attemptsStarted = 1 }: Job) {
  if (timestamp === undefined || attemptsMade > 0 || attemptsStarted > 1) return undefined
  return Math.max(0, Date.now() - timestamp - (opts?.delay ?? 0))
}

/** A queue is one route, and the job it carries continues the trace of the request that added it */
export function describeQueueJob(job: Job = {}, attributes: Attributes = {}) {
  return {
    parent: senderOf(job),
    attributes: {
      ...attributes,
      ...SYSTEM,
      'messaging.destination.name': job.queueName,
      'bullmq.job.name': job.name,
      'bullmq.job.attempt': (job.attemptsMade ?? 0) + 1,
      'bullmq.job.waited_ms': waitedMs(job),
    },
  }
}

/** What the worker of BullMQ calls its function with */
export const isQueueJob = (value: unknown): value is Job =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Job).queueName === 'string' &&
  typeof (value as Job).attemptsMade === 'number'

/** The span that BullMQ expects, for everything it does that is not adding a job */
const IGNORED = {
  setSpanOnContext: (active: Context) => active,
  setAttribute() {},
  setAttributes() {},
  addEvent() {},
  recordException() {},
  end() {},
}

/**
 * BullMQ calls this when it adds a job, and saves what `getMetadata` returns with the job, in the same format as `bullmq-otel`.
 * It asks around workers too, but those are traced where the app's own code runs.
 */
const telemetry = {
  tracer: {
    startSpan(name: string, { kind }: { kind: SpanKind }) {
      const step =
        kind === SpanKind.PRODUCER
          ? startStep({ name, layer: 'external', native: 'BullMQ queue', kind, attributes: SYSTEM })
          : undefined
      if (!step) return IGNORED
      let failure: unknown
      return {
        ...IGNORED,
        setSpanOnContext: () => step.context,
        recordException: (error: unknown) => {
          failure = error
        },
        end: () => step.end(failure),
      }
    },
  },
  contextManager: {
    with: <T>(active: Context, run: () => T) => contexts.with(active, run),
    active: () => contexts.active(),
    getMetadata: (active: Context) => (trace.getSpan(active) ? JSON.stringify(sendContext(active)) : ''),
    fromMetadata: (active: Context) => active,
  },
}

type Queue = { add: unknown; addBulk: unknown; opts?: { telemetry?: unknown }; telemetry?: unknown }

const isQueue = (value: unknown): value is Queue =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Queue).add === 'function' &&
  typeof (value as Queue).addBulk === 'function'

/** Lets a queue or flow producer pass the current trace to the jobs it adds. An app that set this up itself keeps its own. */
export function linkQueue(value: unknown) {
  if (!isQueue(value)) return
  // A queue reads it from its options, and a flow producer from itself
  if (value.opts) value.opts.telemetry ??= telemetry
  value.telemetry ??= telemetry
}

/**
 * Lets the jobs of a BullMQ queue continue the trace of the request that added them.
 *
 * ```ts
 * export const receipts = traceQueue(new Queue('receipts'))
 * ```
 */
export function traceQueue<T extends object>(queue: T): T {
  whenStarted(() => safely(() => linkQueue(queue)))
  return queue
}

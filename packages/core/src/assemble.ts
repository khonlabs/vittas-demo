import type { ErrorImpact, LayerTimes, Process, StackFrame } from '@vittas/contracts'
import type { Layer } from '@vittas/semantics'
import { type AnswerTimes, answerTimesOf, statusCodeOf } from './answer'
import { fingerprintOf, groupingOf } from './fingerprint'
import { impactsOf } from './handled-errors'
import { type Route, routeLabel, routeOf } from './route'
import { isUncaught, type RawException, type Span } from './span'
import { parseStack } from './stack'

export type AssembledSpan = Span & {
  /** Time not spent in child spans */
  selfMs: number
}

/** A span and the request or job it worked for. Null when nobody asked for the work, such as connecting to the database at startup. */
type RoutedSpan = AssembledSpan & { route: Route | null }

/** One request or job received by one service */
export type RequestRecord = AnswerTimes & {
  entry: AssembledSpan
  route: Route
  /** Nothing in the system was waiting for it: it started this trace itself, or came from a queue */
  isRoot: boolean
  /** Null for a background job */
  statusCode: number | null
  /** Size of the body that came in, in bytes. Null when the app doesn't say. */
  requestBytes: number | null
  /** Size of the body that went out, in bytes. Null when the app doesn't say, such as for a stream. */
  responseBytes: number | null
  failed: boolean
  /** Self time of everything under this request, including downstream services */
  layers: LayerTimes
  /** Self time of work inside its own service only */
  serviceLayers: LayerTimes
  /** The error that made this request fail */
  fingerprint: string | null
}

export type ExceptionRecord = {
  span: AssembledSpan
  route: Route | null
  type: string
  message: string
  stack: StackFrame[]
  fingerprint: string
  process: Process
  impact: ErrorImpact
}

export type AssembledTrace = {
  traceId: string
  /** Some step's parent in the same service has not been sent, so the request is still running or the app stopped halfway */
  unfinished: boolean
  spans: RoutedSpan[]
  requests: RequestRecord[]
  exceptions: ExceptionRecord[]
}

type Node = {
  span: AssembledSpan
  failed: boolean
  parent: Node | null
  children: Node[]
  depth: number
  /** How many requests and jobs are around it, with itself */
  entryDepth: number
  /** Everything below a node follows it directly, until and with the one at `end` */
  position: number
  end: number
  isEntry: boolean
  /** The request or job this span worked for, which is itself for an entry */
  entry: Node | null
  /** Where the work began that this was waited for in: the first span, or a job from a queue */
  start: Node
}

type Interval = [start: number, end: number]

/** Total length of the periods, counting overlaps once, so work done at the same time is not subtracted twice */
function covered(intervals: Interval[]) {
  let total = 0
  let reached = Number.NEGATIVE_INFINITY
  for (const [start, end] of intervals.toSorted((a, b) => a[0] - b[0])) {
    if (end <= reached) continue
    total += end - Math.max(start, reached)
    reached = end
  }
  return total
}

/** Clocks of different machines differ, so the times of one say nothing on the other */
const hasSameClock = (a: Span, b: Span) => a.service === b.service

/**
 * How long after its parent a child started. With a clock of its own only its length is known, so it is put in the middle of the parent,
 * as if both network trips took equally long. One that lasts longer than the call to it started with the call.
 */
const offsetIn = (parent: Span, child: Span) =>
  hasSameClock(parent, child)
    ? child.startMs - parent.startMs
    : Math.max(0, parent.durationMs - child.durationMs) / 2

/** The time of a span that is not in its children. Only the part before `untilMs`, counted from its start, when nobody waited for the rest. */
function selfTime(span: Span, children: Span[], untilMs = span.durationMs) {
  const end = Math.max(0, Math.min(untilMs, span.durationMs))
  const inside = (ms: number) => Math.min(Math.max(0, ms), end)
  const inChildren = covered(
    children.map((child) => {
      const start = offsetIn(span, child)
      return [inside(start), inside(start + child.durationMs)]
    }),
  )
  // Subtracting decimals can leave a tiny negative remainder
  return Math.max(0, end - inChildren)
}

export function isEntrySpan(span: Span, parent: Span | null) {
  if (isUncaught(span)) return false
  // Two libraries can measure the same work, one inside the other. A job that another job queued is not that.
  // For a request it says too little, because some frameworks pass one on to themselves with its headers
  const isFromQueue = span.kind === 'consumer' && span.hasRemoteParent
  if (!isFromQueue && parent?.kind === span.kind && parent.service === span.service) return false
  if (span.kind === 'server' || span.kind === 'consumer' || span.layer === 'job') return true
  // An outgoing span without a parent, such as connecting to the database at startup, is not work anyone asked for
  return span.parentSpanId === null && span.kind === 'internal'
}

function buildNodes(received: Span[]) {
  // The SDK may send again when it is not sure the last attempt arrived
  const byId = new Map(received.map((span) => [span.spanId, span]))
  const spans = [...byId.values()]
  const parentOf = (span: Span) => (span.parentSpanId ? byId.get(span.parentSpanId) : undefined)
  const childrenOf = Map.groupBy(
    spans.filter((span) => parentOf(span)),
    (span) => span.parentSpanId,
  )
  const nodes: Node[] = []
  const unvisited = new Set(spans)
  const visit = (span: Span, parent: Node | null): Node => {
    unvisited.delete(span)
    const children = (childrenOf.get(span.spanId) ?? []).filter((child) => unvisited.has(child))
    const node = {
      span: { ...span, selfMs: selfTime(span, children) },
      failed: span.failed || (statusCodeOf(span) ?? 0) >= 500,
      parent,
      depth: parent ? parent.depth + 1 : 0,
      position: nodes.length,
      isEntry: isEntrySpan(span, parent?.span ?? null),
      entry: parent?.entry ?? null,
      entryDepth: parent?.entryDepth ?? 0,
    } as Node
    if (node.isEntry) {
      node.entry = node
      node.entryDepth++
    }
    node.start = parent && !isQueued(node) ? parent.start : node
    nodes.push(node)
    node.children = children.map((child) => visit(child, node))
    node.end = nodes.length - 1
    return node
  }
  for (const span of spans) if (!parentOf(span)) visit(span, null)
  // What is left are spans that are the parent of each other, which is broken data but still happened
  for (const span of unvisited) visit(span, null)
  return nodes
}

/** Work from a queue. Whoever queued it had already moved on, so it is not part of their time or their failure. */
const isQueued = ({ span, isEntry }: Node) => isEntry && span.kind === 'consumer'

/** Every request adds up what is below it, so two services that call each other without an end would take minutes */
const MAX_REQUESTS_BELOW = 30

/** Where the time of a request went until its answer. A hook after that and the rest of a stream go on when nobody waits for them anymore. */
function sumLayers(root: Node, answeredMs: number, include: (node: Node) => boolean): LayerTimes {
  const times: Partial<Record<Layer, number>> = {}
  /** `untilMs` is when the answer began, counted from the start of the node */
  const visit = (node: Node, untilMs: number) => {
    if (node !== root && (isQueued(node) || !include(node))) return
    if (node.entryDepth - root.entryDepth > MAX_REQUESTS_BELOW) return
    const { span, children } = node
    const time =
      untilMs >= span.durationMs
        ? span.selfMs
        : selfTime(
            span,
            children.map((child) => child.span),
            untilMs,
          )
    times[span.layer] = (times[span.layer] ?? 0) + time
    for (const child of children) visit(child, untilWithin(span, child.span, untilMs))
  }
  visit(root, answeredMs)
  return times
}

/** The same moment, counted from the start of a child. Another service that goes on after the call to it ended works for nobody who waits. */
const untilWithin = (parent: Span, child: Span, untilMs: number) =>
  (hasSameClock(parent, child) ? untilMs : Math.min(untilMs, parent.durationMs)) - offsetIn(parent, child)

function bytesOf({ attributes }: Span, name: 'http.request.body.size' | 'http.response.body.size') {
  const bytes = Number(attributes[name])
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null
}

/**
 * The app told the caller what is wrong with the request, such as a 404 for an order that does not exist, so it works as intended.
 * A 4xx that is a mistake of the app is marked as failed, such as an answer that breaks its own schema.
 */
function isRefused({ span }: Node) {
  const status = statusCodeOf(span) ?? 0
  return !span.failed && status >= 400 && status < 500
}

type RouteOfNode = (node: Node) => Route | null
type Recorded = Omit<RawException, 'stacktrace'> & { node: Node; stack: StackFrame[] }
/** `steps` are all that recorded it, the innermost first */
type FoundException = Omit<ExceptionRecord, 'impact'> & { steps: [Node, ...Node[]] }

/** An error that nothing caught is recorded once more where it left the app, which says nothing about where it happened */
const innermostFirst = ({ node: a }: Recorded, { node: b }: Recorded) =>
  Number(isUncaught(a.span)) - Number(isUncaught(b.span)) || b.depth - a.depth || a.position - b.position

/**
 * The same exception is recorded by every layer it passes, and by every step of a request that ran into it.
 * Two requests that failed in the same way have one each, unless one of them waited for the other.
 */
function groupOccurrences(recorded: Recorded[]) {
  const occurrences: Recorded[][] = []
  const ofEntry = new Map<string, Recorded[]>()
  const latest = new Map<string, Recorded[]>()
  // Backwards, so that all layers below one come right before it
  for (const exception of recorded.toReversed()) {
    const { node, type, message } = exception
    const inEntry = [node.entry?.position, type, message].join('\0')
    const inWork = [node.start.position, type, message].join('\0')
    const before = latest.get(inWork)
    const camePast = before && before.at(-1)!.node.position <= node.end
    let occurrence = camePast ? before : ofEntry.get(inEntry)
    if (!occurrence) {
      occurrence = []
      occurrences.push(occurrence)
      ofEntry.set(inEntry, occurrence)
    }
    occurrence.push(exception)
    latest.set(inWork, occurrence)
  }
  return occurrences.map((occurrence) => occurrence.toSorted(innermostFirst))
}

/**
 * An exception happened at the innermost layer, but that is often a library that does not know where the app called it,
 * so use the stack of an outer layer that has app frames.
 */
function collectExceptions(nodes: Node[], routeOfNode: RouteOfNode): FoundException[] {
  const recorded = nodes
    .filter(({ span, entry }) => isUncaught(span) || !entry || !isRefused(entry))
    .flatMap((node) =>
      node.span.exceptions.map(({ stacktrace, ...exception }) => ({
        ...exception,
        node,
        stack: parseStack(stacktrace),
      })),
    )
  return groupOccurrences(recorded)
    .toSorted(([a], [b]) => innermostFirst(a!, b!))
    .map((occurrence) => {
      const innermost = occurrence[0]!
      const { node, type, message, process } = innermost
      const { stack } = occurrence.find(({ stack }) => stack.some((frame) => frame.inApp)) ?? innermost
      const route = routeOfNode(node)
      const grouping = groupingOf({ type, message, stack, route: route && routeLabel(route) })
      return {
        steps: [node, ...occurrence.slice(1).map((recorded) => recorded.node)],
        span: node.span,
        route,
        type,
        message,
        stack,
        fingerprint: fingerprintOf(node.span, grouping),
        process,
      }
    })
}

/** The innermost error under each node, without the errors of jobs that were only put in a queue */
function fingerprintsByNode(exceptions: FoundException[]) {
  const fingerprints = new Map<Node, string>()
  for (const { steps, fingerprint } of exceptions)
    for (let above: Node | null = steps[0]; above && !fingerprints.has(above);) {
      fingerprints.set(above, fingerprint)
      above = above === above.start ? null : above.parent
    }
  return fingerprints
}

/**
 * Spans of HTTP requests and databases come from instrumentation that does not know the app's framework.
 * A service uses only one framework, so take the value from other spans of the same service.
 */
function withFramework(spans: Span[]) {
  const known = new Map(spans.filter((s) => s.framework).map((s) => [s.service, s.framework]))
  return spans.map((s) => (s.framework ? s : { ...s, framework: known.get(s.service) ?? '' }))
}

/** What the parts of a trace that were passed on before say about one that arrives later */
export type EarlierParts = {
  /** They had the start, so requests that arrive later are downstream services */
  rootSeen: boolean
  /** They had the very first span, and the answer to every call and every job in a queue. So a step without its parent is late, and not of work that still runs. */
  complete: boolean
}
export const NO_EARLIER_PARTS: EarlierParts = { rootSeen: false, complete: false }

/** Assembles the spans of one trace into requests and errors. Works even when some spans are missing. */
export function assembleTrace(
  spans: [Span, ...Span[]],
  { rootSeen, complete } = NO_EARLIER_PARTS,
): AssembledTrace {
  const nodes = buildNodes(withFramework(spans))
  const entries = nodes.filter((node) => node.isEntry)
  const routes = new Map(entries.map((node) => [node, routeOf(node.span)]))
  const routeOfNode: RouteOfNode = ({ entry }) => (entry && routes.get(entry)) ?? null
  const exceptions = collectExceptions(nodes, routeOfNode)
  const { failedWith, impactOf } = impactsOf(exceptions)
  const fingerprints = fingerprintsByNode(exceptions)
  const requests = entries.map((node): RequestRecord => {
    const times = answerTimesOf(node.span)
    const { failed } = node
    return {
      ...times,
      entry: node.span,
      route: routes.get(node)!,
      isRoot: node.span.parentSpanId === null || isQueued(node) || (node.parent === null && !rootSeen),
      statusCode: statusCodeOf(node.span),
      requestBytes: bytesOf(node.span, 'http.request.body.size'),
      responseBytes: bytesOf(node.span, 'http.response.body.size'),
      failed,
      layers: sumLayers(node, times.durationMs, () => true),
      serviceLayers: sumLayers(node, times.durationMs, (n) => n.span.service === node.span.service),
      fingerprint: failed ? (failedWith.get(node)?.fingerprint ?? fingerprints.get(node) ?? null) : null,
    }
  })
  return {
    traceId: spans[0].traceId,
    unfinished:
      !complete && nodes.some((node) => !node.parent && node.span.parentSpanId !== null && !node.isEntry),
    spans: nodes.map((node) => ({ ...node.span, route: routeOfNode(node) })),
    requests,
    exceptions: exceptions.map((exception) => {
      const { steps: _steps, ...record } = exception
      return { ...record, impact: impactOf(exception) }
    }),
  }
}

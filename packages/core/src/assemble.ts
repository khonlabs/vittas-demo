import type { ErrorImpact, LayerTimes, Process, StackFrame } from '@vittas/contracts'
import { type Layer, LAYERS } from '@vittas/semantics'
import { type AnswerTimes, answerTimesOf, statusCodeOf } from './answer'
import {
  type EarlierParts,
  fewerSteps,
  isCalledFrom,
  isOver,
  NO_EARLIER_PARTS,
  type PassedStep,
  withSpanIds,
} from './earlier-parts'
import { fingerprintOf, groupingOf } from './fingerprint'
import { impactsOf } from './handled-errors'
import { unansweredCalls } from './missing-spans'
import { type Route, routeLabel, routeOf } from './route'
import { isEntrySpan, isUncaught, type RawException, type Span } from './span'
import { parseStack } from './stack'
import { selfTime, untilWithin } from './step-time'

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
  /** What to remember for the parts that arrive later */
  soFar: EarlierParts
}

type Node = {
  span: AssembledSpan
  failed: boolean
  parent: Node | null
  children: Node[]
  /** What ended inside of it and was passed on with an earlier part of the trace */
  passed: PassedStep[]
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

function buildNodes(received: Span[], steps: PassedStep[]) {
  // The SDK may send again when it is not sure the last attempt arrived
  const byId = new Map(received.map((span) => [span.spanId, span]))
  const spans = [...byId.values()]
  const parentOf = (span: Span) => (span.parentSpanId ? byId.get(span.parentSpanId) : undefined)
  const childrenOf = Map.groupBy(
    spans.filter((span) => parentOf(span)),
    (span) => span.parentSpanId,
  )
  const passedIn = Map.groupBy(steps, (step) => step.parentSpanId)
  const nodes: Node[] = []
  const unvisited = new Set(spans)
  const visit = (span: Span, parent: Node | null): Node => {
    unvisited.delete(span)
    const children = (childrenOf.get(span.spanId) ?? []).filter((child) => unvisited.has(child))
    const passed = passedIn.get(span.spanId) ?? []
    const waitedFor = children.filter((child) => child.kind !== 'consumer' || !isEntrySpan(child, span))
    const node = {
      span: { ...span, selfMs: selfTime(span, [...waitedFor, ...passed]) },
      passed,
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

/** How much of a step that was passed on had happened by then */
const shareUntil = ({ durationMs }: PassedStep, untilMs: number) =>
  untilMs >= durationMs ? 1 : Math.max(0, untilMs) / durationMs

/**
 * Where the time of a request went until its answer, in all services or only in its own.
 * A hook after that and the rest of a stream go on when nobody waits for them anymore.
 */
function sumLayers(root: Node, answeredMs: number, of: 'layers' | 'serviceLayers'): LayerTimes {
  const times: Partial<Record<Layer, number>> = {}
  const add = (layer: Layer, ms: number) => {
    times[layer] = (times[layer] ?? 0) + ms
  }
  /** `untilMs` is when the answer began, counted from the start of the node */
  const visit = (node: Node, untilMs: number) => {
    const { span, children, passed } = node
    if (of === 'serviceLayers' && span.service !== root.span.service) return
    if (node.entryDepth - root.entryDepth > MAX_REQUESTS_BELOW) return
    const waitedFor = children.filter((child) => !isQueued(child))
    const inside = () => [...waitedFor.map((child) => child.span), ...passed]
    add(span.layer, untilMs >= span.durationMs ? span.selfMs : selfTime(span, inside(), untilMs))
    for (const child of waitedFor) visit(child, untilWithin(span, child.span, untilMs))
    for (const step of passed) {
      const share = shareUntil(step, untilWithin(span, step, untilMs))
      for (const layer of LAYERS) if (step[of][layer] !== undefined) add(layer, step[of][layer] * share)
    }
  }
  visit(root, answeredMs)
  return times
}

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

/** What ended while the step around it still runs, so its parent comes with a later part */
const isLoose = ({ span, parent, isEntry }: Node) => !parent && span.parentSpanId !== null && !isEntry

/** Everything in it ended before the step around it will, so all of it counts */
const toPassedStep = (node: Node): PassedStep => ({
  parentSpanId: node.span.parentSpanId!,
  service: node.span.service,
  instance: node.span.instance,
  startMs: node.span.startMs,
  durationMs: node.span.durationMs,
  layers: sumLayers(node, Number.POSITIVE_INFINITY, 'layers'),
  serviceLayers: sumLayers(node, Number.POSITIVE_INFINITY, 'serviceLayers'),
})

function withPart(earlier: EarlierParts, nodes: Node[]): EarlierParts {
  const spans = nodes.map((node) => node.span)
  const spanIds = spans.map((span) => span.spanId)
  const received = new Set(spanIds)
  const steps = earlier.steps.filter((step) => !received.has(step.parentSpanId))
  return {
    startSeen: earlier.startSeen || spans.some((span) => span.parentSpanId === null),
    allAnswered: earlier.allAnswered && unansweredCalls(spans).length === 0,
    spanIds: withSpanIds(earlier.spanIds, spanIds),
    // The step around a late one was passed on already, and does not come again
    steps: isOver(earlier) ? [] : fewerSteps([...steps, ...nodes.filter(isLoose).map(toPassedStep)]),
  }
}

/** Assembles the spans of one trace into requests and errors. Works even when some spans are missing. */
export function assembleTrace(spans: [Span, ...Span[]], earlier = NO_EARLIER_PARTS): AssembledTrace {
  const nodes = buildNodes(withFramework(spans), earlier.steps)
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
      isRoot: isQueued(node) || (node.parent === null && !isCalledFrom(earlier, node.span)),
      statusCode: statusCodeOf(node.span),
      requestBytes: bytesOf(node.span, 'http.request.body.size'),
      responseBytes: bytesOf(node.span, 'http.response.body.size'),
      failed,
      layers: sumLayers(node, times.durationMs, 'layers'),
      serviceLayers: sumLayers(node, times.durationMs, 'serviceLayers'),
      fingerprint: failed ? (failedWith.get(node)?.fingerprint ?? fingerprints.get(node) ?? null) : null,
    }
  })
  const soFar = withPart(earlier, nodes)
  return {
    traceId: spans[0].traceId,
    unfinished: soFar.steps.length > 0,
    soFar,
    spans: nodes.map((node) => ({ ...node.span, route: routeOfNode(node) })),
    requests,
    exceptions: exceptions.map((exception) => {
      const { steps: _steps, ...record } = exception
      return { ...record, impact: impactOf(exception) }
    }),
  }
}

import { expect, test } from 'bun:test'
import type { LayerTimes } from '@vittas/contracts'
import { LAYERS } from '@vittas/semantics'
import { assembleTrace, type RequestRecord } from './assemble'
import { NO_EARLIER_PARTS } from './earlier-parts'
import { awaitingService } from './missing-spans'
import type { Span } from './span'

const span = (patch: Partial<Span>): Span => ({
  traceId: 't',
  spanId: 'request',
  parentSpanId: null,
  hasRemoteParent: false,
  instance: 'api-1',
  name: '',
  kind: 'internal',
  startMs: 0,
  durationMs: 10,
  service: 'api',
  serviceVersion: '',
  environment: 'default',
  framework: '',
  layer: 'provider',
  native: '',
  failed: false,
  statusMessage: '',
  attributes: {},
  exceptions: [],
  ...patch,
})

/** The requests of a trace whose spans are passed on in these parts. What waits for another service goes with the next part, as in the receiver. */
function inParts(parts: Span[][]) {
  const requests: RequestRecord[] = []
  let earlier = NO_EARLIER_PARTS
  let waiting: Span[] = []
  parts.forEach((part, i) => {
    const spans = [...waiting, ...part]
    const held = i < parts.length - 1 ? awaitingService(spans, () => true) : new Set()
    waiting = spans.filter((span) => held.has(span))
    const [first, ...rest] = spans.filter((span) => !held.has(span))
    if (!first) return
    const trace = assembleTrace([first, ...rest], earlier)
    earlier = trace.soFar
    requests.push(...trace.requests)
  })
  return { requests, earlier }
}

/** Every layer, rounded, because adding up in another order gives other last digits */
const rounded = (times: LayerTimes) => LAYERS.map((layer) => Math.round((times[layer] ?? 0) * 1e6) / 1e6)
const summaryOf = ({ requests }: { requests: RequestRecord[] }) =>
  requests
    .map(({ entry, isRoot, durationMs, layers, serviceLayers }) => ({
      id: entry.spanId,
      isRoot,
      durationMs,
      layers: rounded(layers),
      serviceLayers: rounded(serviceLayers),
    }))
    .toSorted((a, b) => (a.id < b.id ? -1 : 1))

/** The same numbers for the same seed, so a failure can be repeated */
function randomFrom(seed: number) {
  let state = seed
  const next = () => {
    state = (Math.imul(state, 48_271) >>> 0) % 2_147_483_647 || 1
    return state / 2_147_483_647
  }
  return { upTo: (max: number) => Math.floor(next() * max), chance: (share: number) => next() < share }
}

/** A trace through services with clocks of their own, its spans in the order in which the receiver gets them */
function randomTrace(seed: number): Span[] {
  const { upTo, chance } = randomFrom(seed)
  const sent: { span: Span; at: number }[] = []
  /** Every process has its own clock, and sends at its own time */
  const newProcess = (service: string) => ({
    service,
    instance: `${service}-${upTo(3)}`,
    clock: upTo(2_000) - 1_000,
    delay: upTo(200),
  })
  type Process = ReturnType<typeof newProcess>
  let ids = 0
  function add(
    { service, instance, clock, delay }: Process,
    start: number,
    end: number,
    patch: Partial<Span>,
  ) {
    const own = span({ service, instance, startMs: start + clock, durationMs: end - start, ...patch })
    sent.push({ span: own, at: end + delay })
  }
  function steps(process: Process, parentSpanId: string, from: number, to: number, depth: number) {
    let at = from
    while (to - at > 4 && chance(0.85)) {
      const start = at + upTo(3)
      const end = start + 1 + upTo(to - start - 1)
      step(process, parentSpanId, start, end, depth)
      // Some run at the same time as the next one
      at = chance(0.3) ? start : end
      if (at === start) at++
    }
  }
  function step(process: Process, parentSpanId: string, start: number, end: number, depth: number) {
    const spanId = `s${ids++}`
    const isCall = depth < 4 && chance(0.25)
    const isQueue = !isCall && depth < 4 && chance(0.1)
    if (isCall && end - start > 6)
      request(newProcess(`service-${depth}`), spanId, start + 2, end - 1, depth + 1)
    if (isQueue) request(newProcess('mailer'), spanId, end + 50, end + 150, depth + 1, 'consumer')
    if (isCall || isQueue)
      return add(process, start, end, {
        spanId,
        parentSpanId,
        layer: 'external',
        kind: isCall ? 'client' : 'producer',
      })
    const layer = chance(0.4) ? 'db' : chance(0.5) ? 'handler' : 'provider'
    if (layer !== 'db') steps(process, spanId, start, end, depth)
    add(process, start, end, { spanId, parentSpanId, layer })
  }
  function request(
    process: Process,
    parentSpanId: string | null,
    start: number,
    end: number,
    depth: number,
    kind: 'server' | 'consumer' = 'server',
  ) {
    const spanId = `r${ids++}`
    steps(process, spanId, start, end, depth)
    add(process, start, end, { spanId, parentSpanId, kind, layer: kind === 'server' ? 'request' : 'job' })
  }
  request(newProcess('api'), chance(0.3) ? 'browser' : null, 0, 400, 0)
  return sent.toSorted((a, b) => a.at - b.at).map(({ span }) => span)
}

test('a trace has the same requests and the same time by layer, whenever it is cut and passed on in parts', () => {
  for (let seed = 1; seed <= 25; seed++) {
    const spans = randomTrace(seed)
    const whole = summaryOf(inParts([spans]))
    for (let cut = 1; cut < spans.length; cut++) {
      const again = cut + Math.ceil((spans.length - cut) / 2)
      const parts = [spans.slice(0, cut), spans.slice(cut, again), spans.slice(again)]
      expect({ seed, cut, requests: summaryOf(inParts(parts)) }).toEqual({ seed, cut, requests: whole })
    }
  }
})

test('a job with thousands of steps knows where its time went, and little of it is remembered until it ends', () => {
  const query = (i: number) =>
    span({ spanId: `q${i}`, parentSpanId: 'job', layer: 'db', startMs: i * 10, durationMs: 7 })
  const parts = Array.from({ length: 20 }, (_, part) =>
    Array.from({ length: 500 }, (_, i) => query(part * 500 + i)),
  )
  const running = inParts(parts)
  expect(running.requests).toEqual([])
  expect(running.earlier.steps.length).toBeLessThan(200)
  const job = span({ spanId: 'job', kind: 'consumer', layer: 'job', durationMs: 100_000 })
  expect(inParts([...parts, [job]]).requests[0]?.layers).toEqual({ job: 30_000, db: 70_000 })
})

test('a stream that stayed open for minutes only counts the steps before its answer, also when they were passed on before it ended', () => {
  const stream = span({
    kind: 'server',
    layer: 'request',
    durationMs: 295_000,
    attributes: { 'fw.answered_ms': '40' },
  })
  const step = (spanId: string, startMs: number, durationMs: number) =>
    span({ spanId, parentSpanId: 'request', layer: 'db', startMs, durationMs })
  const { requests } = inParts([[step('first', 5, 20)], [step('for an event', 90_000, 700)], [stream]])
  expect(requests).toMatchObject([{ durationMs: 40, streamMs: 294_960, layers: { request: 20, db: 20 } }])
})

test('a request that arrives late started something, unless one of our services called it', () => {
  const late = (parentSpanId: string) =>
    span({ spanId: 'late', parentSpanId, kind: 'server', layer: 'request', service: 'orders' })
  const call = span({ spanId: 'call', parentSpanId: 'request', layer: 'external', kind: 'client' })
  const request = span({ parentSpanId: 'a call of a partner', kind: 'server', layer: 'request' })
  const isRoot = (parentSpanId: string) =>
    assembleTrace([late(parentSpanId)], assembleTrace([request, call]).soFar).requests[0]?.isRoot
  expect(isRoot('call')).toBe(false)
  // The app passed the trace on by hand, so there is no step for the call
  expect(isRoot('request')).toBe(false)
  expect(isRoot('another call of the partner')).toBe(true)
})

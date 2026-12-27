import { FRAMEWORKS, RUNTIME_ATTRIBUTES, RUNTIME_METRICS } from '@vitthas/semantics'
import { load, processAt, type SimTrace } from './generate'
import { around, rngFrom } from './random'
import { type Scenario, SCENARIO_START } from './scenario'

export type SimPoint = {
  service: string
  version: string
  name: string
  unit: string
  description: string
  ts: number
  /** Of a histogram, the sum of everything it measured */
  value: number
  attributes?: Record<string, string>
  /** Only for counters and histograms, which add up from this time */
  since?: number
  /** Only for a histogram */
  buckets?: Buckets
  /** Only for what was counted or timed in a request */
  exemplars?: SimExemplar[]
}
/** A single measurement and the step that took it */
export type SimExemplar = { ts: number; value: number; traceId: string; spanId: string }
/** `counts` has one more, for everything above the highest bound */
export type Buckets = { bounds: number[]; counts: number[] }

const EVERY_MS = 60_000
const MB = 1_000_000

/** Small collections are frequent and short, and full ones are rare and long */
const COLLECTIONS = [
  { type: 'minor', perMinute: 40, seconds: 0.001 },
  { type: 'major', perMinute: 2, seconds: 0.012 },
]
const COLLECTION_BOUNDS_S = [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1]
/** What OpenTelemetry uses for a histogram that says nothing else */
const TIMER_BOUNDS_MS = [5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10_000]
/** As many as the SDK keeps for each series and reading */
const MAX_EXEMPLARS = 4

const POOL_SIZE = 10

/** What a histogram holds after measuring these as well */
function withMeasured(bounds: number[], measured: number[], before?: SimPoint) {
  // The last bucket holds everything above the highest bound
  const limits = [...bounds, Number.POSITIVE_INFINITY]
  const counts = before?.buckets?.counts.slice() ?? limits.map(() => 0)
  for (const value of measured) counts[limits.findIndex((limit) => value <= limit)]!++
  return {
    value: measured.reduce((sum, value) => sum + value, before?.value ?? 0),
    buckets: { bounds, counts },
  }
}

const highest = (exemplars: SimExemplar[]) =>
  exemplars.toSorted((a, b) => b.value - a.value).slice(0, MAX_EXEMPLARS)

/** The same trace always counts for the same value, and earlier values are more common. */
function pickValue({ id }: SimTrace, values: string[]) {
  const share = Number.parseInt(id.slice(0, 8), 16) / 2 ** 32
  return values[Math.floor(share ** 2 * values.length)]!
}

/** Measures every service once a minute, like the SDK does inside a real process */
export function createMeter(scenario: Scenario) {
  const r = rngFrom(scenario.seed)
  const totals = new Map<string, SimPoint>()
  /** Services that made a query so far. The SDK finds a pool the first time that it is used. */
  const poolUsers = new Set<string>()
  /** The other services use OpenTelemetry on its own */
  const hasSdk = (service: string) =>
    FRAMEWORKS[scenario.services[service]!.framework].language === 'TypeScript'
  let nextReading = SCENARIO_START

  /** A deploy starts a new process, which adds up from zero */
  function addUp(
    service: string,
    metric: Pick<SimPoint, 'name' | 'unit' | 'description' | 'ts' | 'attributes'>,
    after: (before?: SimPoint) => Pick<SimPoint, 'value' | 'buckets' | 'exemplars'>,
  ) {
    const { version, startedAt } = processAt(scenario, service, metric.ts)
    const key = JSON.stringify([metric.name, service, version, metric.attributes])
    totals.set(key, { ...metric, service, version, since: startedAt, ...after(totals.get(key)) })
  }

  function count(trace: SimTrace) {
    for (const { id: spanId, node, start, duration, failed } of trace.spans) {
      const exemplar = (value: number) => ({ ts: start + duration, value, traceId: trace.id, spanId })
      if (node.attributes?.['db.system.name'] === 'postgresql') poolUsers.add(node.service)
      for (const { service, step, by, ...metric } of scenario.counters) {
        if (failed || service !== node.service || step !== node.name) continue
        const attributes = { [by.attribute]: pickValue(trace, by.values) }
        addUp(service, { ...metric, ts: start, attributes }, (before) => ({
          value: (before?.value ?? 0) + 1,
          exemplars: highest([...(before?.exemplars ?? []), exemplar(1)]),
        }))
      }
      for (const { service, step, ...metric } of scenario.timers) {
        if (service !== node.service || step !== node.name) continue
        addUp(service, { ...metric, unit: 'ms', ts: start }, (before) => ({
          ...withMeasured(TIMER_BOUNDS_MS, [duration], before),
          exemplars: highest([...(before?.exemplars ?? []), exemplar(duration)]),
        }))
      }
    }
  }

  function collectGarbage(service: string, ts: number) {
    for (const { type, perMinute, seconds } of COLLECTIONS) {
      const times = Math.round(around(r, perMinute * (0.2 + load(ts)), 0.2))
      const measured = Array.from({ length: times }, () => around(r, seconds, 0.6))
      const attributes = { [RUNTIME_ATTRIBUTES.collection]: type }
      addUp(service, { ...RUNTIME_METRICS.garbageCollection, ts, attributes }, (before) =>
        withMeasured(COLLECTION_BOUNDS_S, measured, before),
      )
    }
  }

  /** A busy process needs more of everything. Each service starts from a different size, to tell them apart. */
  function gauges(service: string, ts: number, position: number): SimPoint[] {
    const point = { service, version: processAt(scenario, service, ts).version, ts }
    const busy = load(ts)
    const everywhere = [
      {
        ...point,
        ...RUNTIME_METRICS.memory,
        value: Math.round(around(r, (90 + 40 * position + 60 * busy) * MB, 0.03)),
      },
      { ...point, ...RUNTIME_METRICS.cpu, value: around(r, 0.01 + 0.12 * busy, 0.2) },
    ]
    if (!hasSdk(service)) return everywhere
    const eventLoop = {
      ...point,
      ...RUNTIME_METRICS.eventLoopDelay,
      value: around(r, 0.001 + 0.008 * busy, 0.4),
    }
    if (!poolUsers.has(service)) return [...everywhere, eventLoop]
    const wanted = Math.round(around(r, 1 + 6 * busy, 0.25))
    const pool = { [RUNTIME_ATTRIBUTES.pool]: `postgres:5432/${service}` }
    return [
      ...everywhere,
      eventLoop,
      {
        ...point,
        ...RUNTIME_METRICS.connections,
        value: Math.min(wanted, POOL_SIZE),
        attributes: { ...pool, [RUNTIME_ATTRIBUTES.connectionState]: 'used' },
      },
      {
        ...point,
        ...RUNTIME_METRICS.connectionQueue,
        value: Math.max(0, wanted - POOL_SIZE),
        attributes: pool,
      },
    ]
  }

  function read(ts: number) {
    const services = Object.keys(scenario.services)
    for (const service of services.filter(hasSdk)) collectGarbage(service, ts)
    const running = [...totals.values()].filter(
      ({ service, version }) => version === processAt(scenario, service, ts).version,
    )
    const points = [
      ...services.flatMap((service, i) => gauges(service, ts, i)),
      ...running.map((total) => ({ ...total, ts })),
    ]
    // The totals go on, but a measurement is only sent once
    for (const total of totals.values()) total.exemplars = []
    return points
  }

  return {
    /** Counts these traces, oldest first, and returns every reading that was due until this time */
    measure(traces: SimTrace[], until: number) {
      const points: SimPoint[] = []
      const readUntil = (ts: number) => {
        for (; nextReading <= ts; nextReading += EVERY_MS) points.push(...read(nextReading))
      }
      for (const trace of traces) {
        readUntil(trace.spans[0]!.start)
        count(trace)
      }
      readUntil(until)
      return points
    },
  }
}

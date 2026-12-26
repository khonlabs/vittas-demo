import { FRAMEWORKS, RUNTIME_METRICS } from '@vitthas/semantics'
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
  value: number
  attributes?: Record<string, string>
  /** Only for a counter, which adds up from this time */
  since?: number
}

const EVERY_MS = 60_000
const MB = 1_000_000

/** The same trace always counts for the same value, and earlier values are more common. */
function pickValue({ id }: SimTrace, values: string[]) {
  const share = Number.parseInt(id.slice(0, 8), 16) / 2 ** 32
  return values[Math.floor(share ** 2 * values.length)]!
}

/** Measures every service once a minute, like the SDK does inside a real process */
export function createMeter(scenario: Scenario) {
  const r = rngFrom(scenario.seed)
  const totals = new Map<string, SimPoint>()
  let nextReading = SCENARIO_START

  function count(trace: SimTrace) {
    for (const { node, start, failed } of trace.spans) {
      for (const { service, step, by, ...metric } of scenario.counters) {
        if (failed || service !== node.service || step !== node.name) continue
        const { version, startedAt } = processAt(scenario, service, start)
        const value = pickValue(trace, by.values)
        const key = JSON.stringify([metric.name, version, value])
        const before = totals.get(key)?.value ?? 0
        totals.set(key, {
          ...metric,
          service,
          version,
          ts: start,
          since: startedAt,
          attributes: { [by.attribute]: value },
          value: before + 1,
        })
      }
    }
  }

  /** A busy process needs more of everything. Each service starts from a different size, to tell them apart. */
  function runtime(service: string, ts: number, position: number): SimPoint[] {
    const point = { service, version: processAt(scenario, service, ts).version, ts }
    const busy = load(ts)
    const { language } = FRAMEWORKS[scenario.services[service]!.framework]
    return [
      {
        ...point,
        name: RUNTIME_METRICS.memory,
        unit: 'By',
        description: 'Memory that the process holds',
        value: Math.round(around(r, (90 + 40 * position + 60 * busy) * MB, 0.03)),
      },
      {
        ...point,
        name: RUNTIME_METRICS.cpu,
        unit: '1',
        description: 'Share of all processors of the machine that the process used',
        value: around(r, 0.01 + 0.12 * busy, 0.2),
      },
      ...(language === 'TypeScript'
        ? [
            {
              ...point,
              name: RUNTIME_METRICS.eventLoopDelay,
              unit: 's',
              description: 'How late the event loop was in the slowest 1% of checks',
              value: around(r, 0.001 + 0.008 * busy, 0.4),
            },
          ]
        : []),
    ]
  }

  function read(ts: number) {
    const running = [...totals.values()].filter(
      ({ service, version }) => version === processAt(scenario, service, ts).version,
    )
    return [
      ...Object.keys(scenario.services).flatMap((service, i) => runtime(service, ts, i)),
      ...running.map((total) => ({ ...total, ts })),
    ]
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

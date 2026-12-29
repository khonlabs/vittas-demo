import type { MetricDetail, MetricKind, MetricSummary, TraceMetrics } from '@vittas/contracts'
import {
  DOTNET_METRICS,
  GO_METRICS,
  JVM_METRICS,
  PHP_METRICS,
  PYTHON_METRICS,
  RUNTIME_ATTRIBUTES,
  RUNTIME_METRICS,
} from '@vittas/semantics'
import { bytes, decimal, ms, percent, times } from './format'

/** What an SDK measures about the process it runs in, in the order in which it is shown. */
const RUNTIME: Record<string, string> = {
  [RUNTIME_METRICS.memory.name]: 'Memory',
  [JVM_METRICS.heap]: 'Heap in use',
  [DOTNET_METRICS.heap]: 'Heap in use',
  [RUNTIME_METRICS.garbageCollection.name]: 'Garbage collection',
  [GO_METRICS.garbageCollection]: 'Garbage collection',
  [JVM_METRICS.garbageCollection]: 'Garbage collection',
  [PYTHON_METRICS.garbageCollection]: 'Garbage collection',
  [PHP_METRICS.garbageCollection]: 'Garbage collection',
  [DOTNET_METRICS.garbageCollection]: 'Garbage collection',
  [RUNTIME_METRICS.cpu.name]: 'Processor use',
  [RUNTIME_METRICS.eventLoopDelay.name]: 'Event loop delay',
  [PYTHON_METRICS.eventLoopDelay]: 'Event loop delay',
  [GO_METRICS.schedulingDelay]: 'Scheduling delay',
  [GO_METRICS.goroutines]: 'Goroutines',
  [JVM_METRICS.threads]: 'Threads',
  [PYTHON_METRICS.threads]: 'Threads',
  [DOTNET_METRICS.threads]: 'Threads',
  [DOTNET_METRICS.threadQueue]: 'Waiting for a thread',
  [PHP_METRICS.processes]: 'PHP processes',
  [PHP_METRICS.requestQueue]: 'Waiting for a process',
  [RUNTIME_METRICS.connections.name]: 'Database connections',
  [RUNTIME_METRICS.connectionQueue.name]: 'Waiting for a connection',
}

type Named = Pick<MetricSummary, 'name'>

const isRuntimeMetric = ({ name }: Named) => name in RUNTIME

export const runtimeMetricsOf = <Metric extends Named>(metrics: Metric[]) =>
  Object.keys(RUNTIME).flatMap((name) => metrics.filter((metric) => metric.name === name))

export const ownMetricsOf = <Metric extends Named>(metrics: Metric[]) =>
  metrics.filter((metric) => !isRuntimeMetric(metric))

/** Metrics have no title, so all others go by the name they have in the code. */
export const metricTitle = (name: string) => RUNTIME[name] ?? name

type Measured = Pick<MetricSummary, 'name' | 'service' | 'environment'>

/** Every word has to be in its title, its name in the code or its service, so "memory orders" finds the memory of orders-api. */
export function matchesMetric({ name, service }: Pick<Measured, 'name' | 'service'>, text: string) {
  const known = `${metricTitle(name)} ${name} ${service}`.toLowerCase()
  return text
    .toLowerCase()
    .split(/\s+/)
    .every((word) => known.includes(word))
}

/** What each service measured in each environment. What an app counts itself comes first, and so does its service, because someone chose to count it. */
export const metricsByService = <Metric extends Measured>(metrics: Metric[]) =>
  [
    ...Map.groupBy([...ownMetricsOf(metrics), ...runtimeMetricsOf(metrics)], ({ service, environment }) =>
      JSON.stringify([service, environment]),
    ).values(),
  ].map((metrics) => ({ service: metrics[0]!.service, environment: metrics[0]!.environment, metrics }))

/** OpenTelemetry writes units as UCUM codes, such as `By` for bytes and `s` for seconds. */
const MS_IN: Record<string, number> = { ns: 1e-6, us: 1e-3, ms: 1, s: 1000, min: 60_000, h: 3_600_000 }
const BYTES_IN: Record<string, number> = { By: 1, KiBy: 1024, MiBy: 1024 ** 2, kBy: 1e3, MBy: 1e6, GBy: 1e9 }

type Measure = {
  /** Turns a number of the metric into what `format` and `rise` are in */
  factor: number
  format: (n: number) => string
  /** How far above its usual value a process has to be before that can explain a slow request. Twice a tiny value is still tiny. */
  rise: number
}

function measureOf({ name, unit }: Pick<MetricDetail, 'name' | 'unit'>): Measure {
  const inMs = MS_IN[unit]
  if (inMs) return { factor: inMs, format: ms, rise: 10 }
  const inBytes = BYTES_IN[unit]
  if (inBytes) return { factor: inBytes, format: bytes, rise: 50_000_000 }
  const share = { format: percent, rise: 0.05 }
  if (unit === '%') return { factor: 0.01, ...share }
  // `1` can also be a plain count. Only the name says that it is a share of something.
  if (unit === '1' && /utilization|ratio/.test(name)) return { factor: 1, ...share }
  // `{request}` is a note about what is counted, not a unit
  const plain = unit === '1' || unit === '' || unit.startsWith('{')
  return { factor: 1, format: plain ? decimal : (n) => `${decimal(n)} ${unit}`, rise: 1 }
}

/** What a number of this metric looks like to people. */
export function metricFormat(metric: Pick<MetricDetail, 'name' | 'unit'>): (n: number) => string {
  const { factor, format } = measureOf(metric)
  return (n) => format(n * factor)
}

/** What the one number of a metric is. */
export const VALUE_LABELS: Record<MetricKind, string> = {
  gauge: 'average',
  amount: 'average',
  counter: 'total',
  histogram: 'p95',
}

const DIMENSIONS: Record<string, string> = {
  none: 'Nothing',
  service: 'Service',
  environment: 'Environment',
  instance: 'Process',
  [`attributes.${RUNTIME_ATTRIBUTES.collection}`]: 'Kind',
  [`attributes.${RUNTIME_ATTRIBUTES.jvmCollection}`]: 'Kind',
  [`attributes.${RUNTIME_ATTRIBUTES.pythonCollection}`]: 'Generation',
  [`attributes.${RUNTIME_ATTRIBUTES.processState}`]: 'State',
  [`attributes.${RUNTIME_ATTRIBUTES.pool}`]: 'Database',
  [`attributes.${RUNTIME_ATTRIBUTES.connectionState}`]: 'State',
}

export const dimensionLabel = (dimension: string) =>
  DIMENSIONS[dimension] ?? dimension.replace('attributes.', '')

/** The values that tell one series of a metric from the others, such as "Database: shop, State: used" */
export const attributesText = (attributes: Record<string, string>) =>
  Object.entries(attributes)
    .map(([name, value]) => `${dimensionLabel(`attributes.${name}`)}: ${value}`)
    .join(', ')

/** Less than this can be the difference between a quiet and a busy hour. */
const HIGH_RATIO = 2

type Reading = TraceMetrics['processes'][number]['readings'][number]

/** How the process did while a request ran, compared with what is usual */
export function comparedWithUsual(reading: Reading) {
  const { value, usual } = reading
  if (usual === null) return { high: false, text: '' }
  const { factor, format, rise } = measureOf(reading)
  const usually = format(usual * factor)
  const high = value >= usual * HIGH_RATIO && (value - usual) * factor >= rise
  return {
    high,
    text: high && usual > 0 ? `${times(value / usual)} the usual ${usually}` : `Usually ${usually}`,
  }
}

/** A line keeps its color when others grow past it, because colors go by name and not by size. */
export function lineColors(names: string[]) {
  const order = names.toSorted()
  return (name: string) => `var(--line-${order.indexOf(name) + 1})`
}

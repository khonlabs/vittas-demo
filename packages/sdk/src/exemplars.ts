import {
  type Attributes,
  type Context,
  type Counter,
  type Histogram,
  type Meter,
  type MeterOptions,
  type MetricOptions,
  trace,
} from '@opentelemetry/api'
import { type ExportResult, ExportResultCode } from '@opentelemetry/core'
import { JsonMetricsSerializer } from '@opentelemetry/otlp-transformer'
import { MeterProvider, type PushMetricExporter, type ResourceMetrics } from '@opentelemetry/sdk-metrics'
import { epochOf, now } from './clock'
import { contexts } from './contexts'
import type { Outbox } from './outbox'
import { safely } from './safely'
import { keepEnclosing } from './step'

/*
 * A point of a metric is a total, so it cannot say which request it came from. OpenTelemetry sends a few single measurements
 * next to it for that, called exemplars. Its SDKs for Go and Java do it by themselves, and the one for JavaScript does not.
 */

/** As OTLP writes it */
type Exemplar = { timeUnixNano: string; asDouble: number; traceId: string; spanId: string }

/** For each series and each time metrics are sent. People look for the request behind a high value, so the highest stay. */
const KEPT = 4
/** An attribute with a value of its own for every request must not fill the memory of the app */
const MAX_SERIES = 1_000

/** The order in which the app wrote the attributes makes no difference to OpenTelemetry either */
const seriesOf = (scope: string, metric: string, attributes: Attributes) =>
  JSON.stringify([scope, metric, Object.entries(attributes).sort(([a], [b]) => (a < b ? -1 : 1))])

/** The measurements that were taken in a request since metrics were last sent */
export class Exemplars {
  #series = new Map<string, Exemplar[]>()

  add(series: string, value: number, measuredIn: Context) {
    const kept = this.#series.get(series)
    const lowest = kept?.length === KEPT ? kept.at(-1) : undefined
    if (lowest ? value <= lowest.asDouble : !kept && this.#series.size === MAX_SERIES) return
    // Asking for the span makes one for a step that may be too short to need it, so this comes last
    const span = trace.getSpanContext(measuredIn)
    if (!span) return
    // The step that measured something is worth showing, however short it was
    keepEnclosing(measuredIn)
    const { traceId, spanId } = span
    const timeUnixNano = String(BigInt(Math.round(epochOf(now()) * 1_000)) * 1_000n)
    const highest = [...(kept ?? []), { timeUnixNano, asDouble: value, traceId, spanId }]
      .sort((a, b) => b.asDouble - a.asDouble)
      .slice(0, KEPT)
    this.#series.set(series, highest)
  }

  /** Each one is sent once */
  take() {
    const taken = this.#series
    this.#series = new Map()
    return taken
  }
}

type Measure = (value: number, attributes?: Attributes, measuredIn?: Context) => void

/** Makes the counters and histograms of the whole app remember their requests, also those of other libraries */
export class LinkingMeterProvider extends MeterProvider {
  readonly #exemplars: Exemplars

  constructor(options: ConstructorParameters<typeof MeterProvider>[0], exemplars: Exemplars) {
    super(options)
    this.#exemplars = exemplars
  }

  override getMeter(scope: string, version?: string, options?: MeterOptions): Meter {
    const meter = super.getMeter(scope, version, options)
    const linked =
      (metric: string, measure: Measure): Measure =>
      (value, attributes = {}, measuredIn = contexts.active()) => {
        measure(value, attributes, measuredIn)
        // OpenTelemetry refuses these
        if (!(value >= 0)) return
        safely(() => this.#exemplars.add(seriesOf(scope, metric, attributes), value, measuredIn))
      }
    // Everything else stays with the meter of OpenTelemetry
    return Object.assign(Object.create(meter) as Meter, {
      createCounter(name: string, options?: MetricOptions): Counter {
        const counter = meter.createCounter(name, options)
        return { add: linked(name, (...args) => counter.add(...args)) }
      },
      createHistogram(name: string, options?: MetricOptions): Histogram {
        const histogram = meter.createHistogram(name, options)
        return { record: linked(name, (...args) => histogram.record(...args)) }
      },
    })
  }
}

/** The parts of an OTLP request that exemplars go into. It has the same order as the metrics it was made from. */
type Body = {
  resourceMetrics: {
    scopeMetrics: { metrics: Record<string, { dataPoints?: { exemplars?: Exemplar[] }[] }>[] }[]
  }[]
}

function withExemplars(body: Uint8Array, { scopeMetrics }: ResourceMetrics, taken: Map<string, Exemplar[]>) {
  const request = JSON.parse(new TextDecoder().decode(body)) as Body
  scopeMetrics.forEach(({ scope, metrics }, s) =>
    metrics.forEach(({ descriptor, dataPoints }, m) => {
      const encoded = request.resourceMetrics[0]!.scopeMetrics[s]!.metrics[m]!
      const points = (encoded.sum ?? encoded.histogram ?? encoded.exponentialHistogram)?.dataPoints
      dataPoints.forEach(({ attributes }, p) => {
        const exemplars = taken.get(seriesOf(scope.name, descriptor.name, attributes))
        if (exemplars && points) points[p]!.exemplars = exemplars
      })
    }),
  )
  return new TextEncoder().encode(JSON.stringify(request))
}

/** Sends the metrics of OpenTelemetry together with their exemplars */
export class LinkingMetricExporter implements PushMetricExporter {
  readonly #outbox: Outbox
  readonly #exemplars: Exemplars

  constructor(outbox: Outbox, exemplars: Exemplars) {
    this.#outbox = outbox
    this.#exemplars = exemplars
  }

  export(measured: ResourceMetrics, done: (result: ExportResult) => void) {
    const taken = this.#exemplars.take()
    const count = measured.scopeMetrics.reduce((sum, { metrics }) => sum + metrics.length, 0)
    this.#outbox.post(count, () => {
      const body = JsonMetricsSerializer.serializeRequest(measured)
      if (!body || taken.size === 0) return body
      return safely(() => withExemplars(body, measured, taken)) ?? body
    })
    done({ code: ExportResultCode.SUCCESS })
  }

  forceFlush() {
    return this.#outbox.flush()
  }

  shutdown() {
    return this.#outbox.flush()
  }
}

import type { Attributes, Counter, Histogram, Meter, MetricOptions } from '@opentelemetry/api'
import { aside, getRuntime, whenStarted } from './runtime'
import { safely } from './safely'

/**
 * Files usually make their metrics while they are imported, before the app has started the SDK.
 * OpenTelemetry ignores a metric made that early for as long as the app runs, so make it once the SDK has started.
 */
export function onceStarted<Instrument>(create: (meter: Meter) => Instrument) {
  let instrument: Instrument | undefined
  whenStarted(() => {
    instrument = safely(() => create(getRuntime()!.meter))
  })
  return () => instrument
}

/** IDs of a database are often a `BigInt`, which OpenTelemetry cannot write */
const readable = (attributes?: Attributes) =>
  attributes &&
  Object.fromEntries(
    Object.entries(attributes).map(([name, value]) => [
      name,
      typeof value === 'bigint' ? String(value as unknown) : value,
    ]),
  )

/** A number that cannot be sent must not stop the work that it is about */
const measure = (work: () => void) => safely(() => aside(work))

/**
 * Counts something that happens in the app.
 *
 * ```ts
 * const ordersCreated = counter('orders.created', { description: 'Orders that were paid' })
 * ordersCreated.add(1, { plan: 'pro' })
 * ```
 */
export function counter(name: string, options?: MetricOptions): Counter {
  const instrument = onceStarted((meter) => meter.createCounter(name, options))
  return {
    add: (value, attributes, context) =>
      measure(() => instrument()?.add(value, readable(attributes), context)),
  }
}

/**
 * Measures something whose size matters, such as how long an email takes to send. Vittas shows its percentiles.
 *
 * ```ts
 * const emailDuration = histogram('email.duration', { unit: 'ms' })
 * emailDuration.record(elapsed)
 * ```
 */
export function histogram(name: string, options?: MetricOptions): Histogram {
  const instrument = onceStarted((meter) => meter.createHistogram(name, options))
  return {
    record: (value, attributes, context) =>
      measure(() => instrument()?.record(value, readable(attributes), context)),
  }
}

/**
 * Reads a value that goes up and down, such as the length of a queue, each time metrics are sent.
 *
 * ```ts
 * gauge('queue.length', () => queue.length)
 * ```
 */
export function gauge(name: string, read: () => number | Promise<number>, options?: MetricOptions) {
  onceStarted((meter) =>
    meter.createObservableGauge(name, options).addCallback(async (result) => result.observe(await read())),
  )
}

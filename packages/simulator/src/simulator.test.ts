import { describe, expect, test } from 'bun:test'
import { RUNTIME_ATTRIBUTES, RUNTIME_METRICS, type RuntimeMetric } from '@vittas/semantics'
import { createGenerator } from './generate'
import { logsOf } from './logs'
import { createMeter } from './meter'
import { toOtlpTraces } from './otlp'
import { HOUR, SCENARIO_NOW, SCENARIO_START } from './scenario'
import { SCENARIOS } from './scenarios'

describe.each(SCENARIOS.map((s) => [s.name, s] as const))('%s', (_, scenario) => {
  const generator = createGenerator(scenario)
  const traces = generator.times(SCENARIO_START, SCENARIO_NOW, 2_000).map((ts) => generator.trace(ts))

  test('every route gets requests, and every service they pass through is declared', () => {
    expect(new Set(traces.map((t) => t.route.id))).toEqual(new Set(scenario.routes.map((r) => r.id)))
    const services = new Set(traces.flatMap((t) => t.spans.map((s) => s.node.service)))
    expect([...services].sort()).toEqual(Object.keys(scenario.services).sort())
  })

  test('the answers refer to routes and deploys that exist', () => {
    const entries = new Set(
      traces.flatMap((t) => [`${t.route.method} ${t.route.path}`, ...t.spans.map((s) => s.node.name)]),
    )
    for (const { service, route, version } of scenario.problems) {
      expect(entries).toContain(route)
      expect(Object.keys(scenario.services)).toContain(service)
      if (version) expect(scenario.deploys).toContainEqual(expect.objectContaining({ service, version }))
    }
  })

  test('every kind of log, every counter and every timer comes from a step that happens', () => {
    const written = new Set(
      traces.flatMap((t) => logsOf(scenario, t)).map((log) => `${log.logger} ${log.level}`),
    )
    for (const { logger, level } of scenario.logs) expect(written).toContain(`${logger} ${level}`)
    const measured = new Set(
      createMeter(scenario)
        .measure(traces, SCENARIO_NOW)
        .map(({ name }) => name),
    )
    for (const { name } of [...scenario.counters, ...scenario.timers]) expect(measured).toContain(name)
  })

  test('a request that failed has a log with its error, on the step that threw it', () => {
    const failed = traces.find((t) => t.status >= 500)!
    const thrower = failed.spans.find((s) => s.node.error)!
    expect(logsOf(scenario, failed)).toContainEqual(
      expect.objectContaining({ level: 'error', spanId: thrower.id, error: thrower.node.error }),
    )
  })

  test('deploys that cause issues have a visible effect', () => {
    const slowest = scenario.routes.map((route) => {
      const own = traces.filter((t) => t.route === route)
      return scenario.deploys.map(({ ts }) => {
        const mean = (part: typeof own) =>
          part.reduce((sum, t) => sum + t.spans[0]!.duration, 0) / (part.length || 1)
        return (
          mean(own.filter((t) => t.spans[0]!.start >= ts)) / mean(own.filter((t) => t.spans[0]!.start < ts))
        )
      })
    })
    expect(Math.max(...slowest.flat().filter(Number.isFinite))).toBeGreaterThan(1.5)
  })
})

test('two generators never make the same trace id, also when one comes to the random numbers of the other', () => {
  const [shop] = SCENARIOS
  const first = createGenerator(shop!, 1)
  const ids = new Set(Array.from({ length: 50 }, () => first.trace(SCENARIO_NOW).id))
  // Seeds that are this far apart begin one random number later
  const later = Array.from({ length: 2_000 }, (_, i) => (1 + Math.imul(i + 1, 0x6d2b79f5)) >>> 0)
  expect(later.filter((seed) => ids.has(createGenerator(shop!, seed).trace(SCENARIO_NOW).id))).toEqual([])
})

test('the same seed gives the same data, exported as OTLP split by service', () => {
  const [scenario] = SCENARIOS
  const make = () => toOtlpTraces(scenario!, [createGenerator(scenario!).trace(SCENARIO_NOW)], 0)
  expect(make()).toEqual(make())
  const services = make().resourceSpans.map((r) => r.resource.attributes[0]!.value.stringValue)
  expect(new Set(services).size).toBe(services.length)
})

test('a counter adds up until its service is deployed, then starts again from zero', () => {
  const shop = SCENARIOS.find(({ id }) => id === 'talad-shop')!
  const deploy = shop.deploys.find(({ service }) => service === 'orders-api')!
  const generator = createGenerator(shop)
  const traces = generator.times(SCENARIO_START, SCENARIO_NOW, 2_000).map((ts) => generator.trace(ts))
  const orders = createMeter(shop)
    .measure(traces, SCENARIO_NOW)
    .filter((p) => p.name === 'shop.orders.created' && p.attributes!['payment.method'] === 'promptpay')

  const before = orders.filter(({ ts }) => ts < deploy.ts)
  const after = orders.filter(({ ts }) => ts >= deploy.ts)
  for (const part of [before, after])
    expect(part.map(({ value }) => value)).toEqual(part.map(({ value }) => value).toSorted((a, b) => a - b))
  expect(before.at(-1)!).toMatchObject({ version: 'v2.13.4', since: SCENARIO_START })
  expect(after[0]!).toMatchObject({ version: 'v2.14.0', since: deploy.ts })
  expect(after[0]!.value).toBeLessThan(before.at(-1)!.value)
})

test('the slowest measurement of a timer leads to the step that took that long, and is sent once', () => {
  const shop = SCENARIOS.find(({ id }) => id === 'talad-shop')!
  const generator = createGenerator(shop)
  const traces = generator.times(SCENARIO_START, SCENARIO_NOW, 500).map((ts) => generator.trace(ts))
  const steps = traces.flatMap(({ id, spans }) =>
    spans.map((span) => ({ traceId: id, spanId: span.id, value: span.duration, name: span.node.name })),
  )
  const slowest = steps
    .filter(({ name }) => name === 'PaymentsClient.charge')
    .reduce((a, b) => (b.value > a.value ? b : a))
  const sent = createMeter(shop)
    .measure(traces, SCENARIO_NOW)
    .filter(({ name }) => name === 'shop.payment.duration')
    .flatMap(({ exemplars }) => exemplars!)
  const { name: _, ...expected } = slowest
  expect(sent.filter(({ spanId }) => spanId === slowest.spanId)).toEqual([expect.objectContaining(expected)])
})

test('services with the SDK report garbage collection, and their connections once they made a query', () => {
  const booking = SCENARIOS.find(({ services }) => 'payment-hooks' in services)!
  const generator = createGenerator(booking)
  const traces = generator.times(SCENARIO_START, SCENARIO_NOW, 500).map((ts) => generator.trace(ts))
  const points = createMeter(booking).measure(traces, SCENARIO_NOW)
  const pointsOf = ({ name }: RuntimeMetric) => points.filter((point) => point.name === name)
  const { garbageCollection, connections, connectionQueue } = RUNTIME_METRICS
  for (const metric of [garbageCollection, connections, connectionQueue]) {
    // The others are written in PHP and Go
    expect(new Set(pointsOf(metric).map(({ service }) => service))).toEqual(new Set(['payment-hooks']))
  }
  expect(pointsOf(connections)[0]!.ts).toBeGreaterThan(pointsOf(garbageCollection)[0]!.ts)
})

test('a histogram adds up, and every value is in one of its buckets', () => {
  const [scenario] = SCENARIOS
  const full = createMeter(scenario!)
    .measure([], SCENARIO_START + HOUR)
    .filter(
      ({ service, attributes }) =>
        service === 'gateway' && attributes?.[RUNTIME_ATTRIBUTES.collection] === 'major',
    )
  const sizes = full.map(({ buckets }) => buckets!.counts.reduce((sum, n) => sum + n, 0))
  expect(sizes).toEqual(sizes.toSorted((a, b) => a - b))
  expect(sizes.at(-1)!).toBeGreaterThan(20)
  // Full collections take 12 ms in the sample data
  expect(full.at(-1)!.value / sizes.at(-1)!).toBeWithin(0.008, 0.025)
})

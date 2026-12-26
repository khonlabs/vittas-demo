import { describe, expect, test } from 'bun:test'
import { createGenerator } from './generate'
import { logsOf } from './logs'
import { createMeter } from './meter'
import { toOtlpTraces } from './otlp'
import { SCENARIO_NOW, SCENARIO_START } from './scenario'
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

  test('every kind of log and every counter comes from a step that happens', () => {
    const written = new Set(
      traces.flatMap((t) => logsOf(scenario, t)).map((log) => `${log.logger} ${log.level}`),
    )
    for (const { logger, level } of scenario.logs) expect(written).toContain(`${logger} ${level}`)
    const measured = new Set(
      createMeter(scenario)
        .measure(traces, SCENARIO_NOW)
        .map(({ name }) => name),
    )
    for (const { name } of scenario.counters) expect(measured).toContain(name)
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

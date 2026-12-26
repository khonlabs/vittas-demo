import { setTimeout as sleep } from 'node:timers/promises'
import { API_KEY_HEADER } from '@vitthas/semantics'
import { createGenerator, type SimTrace } from './generate'
import { createMeter } from './meter'
import { toOtlpLogs, toOtlpMetrics, toOtlpTraces } from './otlp'
import { HOUR, type Scenario, SCENARIO_NOW, SCENARIO_START } from './scenario'

const BATCH_TRACES = 200
const LIVE_TICK_MS = 1_000
const MAX_RETRIES = 30

type Target = { endpoint: string; apiKey: string; signal?: AbortSignal }

async function post({ endpoint, apiKey, signal }: Target, path: string, body: unknown) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(new URL(path, endpoint), {
      method: 'POST',
      headers: { 'content-type': 'application/json', [API_KEY_HEADER]: apiKey },
      body: JSON.stringify(body),
      signal,
    })
    if (response.ok) return
    if (response.status !== 503 || attempt === MAX_RETRIES)
      throw new Error(`${path} answered ${response.status}: ${await response.text()}`)
    // Do what the receiver asks, like a real SDK
    await sleep(Number(response.headers.get('retry-after') ?? 1) * 1000, undefined, { signal })
  }
}

type SimulateOptions = Target & {
  scenario: Scenario
  /** How many traces of the last 24 hours to send */
  requests?: number
  /** Keep sending in real time after the past data ends */
  live?: boolean
  seed?: number
  /** When the past data ends */
  now?: number
}

/**
 * Sends a simulated system the same way as a real app, through OTLP and deploy reports. It never writes to the database itself.
 * Returns how many past traces were sent, so the caller knows when the receiver has written all of them.
 */
export async function simulate({
  scenario,
  requests = scenario.requests,
  live,
  seed,
  now = Date.now(),
  ...target
}: SimulateOptions) {
  // A new random seed every time, so sending again does not reuse trace ids
  const generator = createGenerator(scenario, seed ?? crypto.getRandomValues(new Uint32Array(1))[0])
  const meter = createMeter(scenario)
  const shift = now - SCENARIO_NOW

  async function send(traces: SimTrace[], until: number) {
    const points = meter.measure(traces, until)
    await Promise.all([
      traces.length > 0 && post(target, '/v1/traces', toOtlpTraces(scenario, traces, shift)),
      traces.length > 0 && post(target, '/v1/logs', toOtlpLogs(scenario, traces, shift)),
      points.length > 0 && post(target, '/v1/metrics', toOtlpMetrics(points, shift)),
    ])
  }

  for (const { id: _, previousVersion: __, ts, ...deploy } of scenario.deploys)
    await post(target, '/v1/deploys', { ...deploy, deployedAt: new Date(ts + shift).toISOString() })

  const times = generator.times(SCENARIO_START, SCENARIO_NOW, requests)
  for (let i = 0; i < times.length; i += BATCH_TRACES) {
    const batch = times.slice(i, i + BATCH_TRACES)
    await send(
      batch.map((ts) => generator.trace(ts)),
      batch.at(-1)!,
    )
  }

  const perTick = scenario.requests / ((24 * HOUR) / LIVE_TICK_MS)
  let owed = 0
  while (live && !target.signal?.aborted) {
    await sleep(LIVE_TICK_MS, undefined, { signal: target.signal })
    owed += perTick
    const ts = Date.now() - shift
    const traces = Array.from({ length: Math.floor(owed) }, () =>
      generator.trace(ts - LIVE_TICK_MS * Math.random()),
    )
    owed -= traces.length
    await send(traces, ts)
  }
  return times.length
}

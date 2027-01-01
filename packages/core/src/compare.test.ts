import { describe, expect, test } from 'bun:test'
import { compareSamples, EMPTY_SAMPLE, type Habits, isFailingOver, isSpeedBack, type Sample } from './compare'
import { compareWindows } from './compare-window'

/** Log-normal latency around the median `ms` */
const sample = (count: number, ms: number, { failures = 0, sigma = 0.35 } = {}): Sample => ({
  count,
  failures,
  successes: count - failures,
  p95: ms * Math.exp(1.645 * sigma),
  logMean: Math.log(ms),
  logVariance: sigma ** 2,
  periods: 12,
  layers: { handler: 5, db: ms - 5 },
})
const verdict = (before: Sample, after: Sample, habits?: Habits) =>
  compareSamples(before, after, habits).verdict

describe('deciding whether a route really changed', () => {
  test('a clear slowdown or speedup shows up with few requests', () => {
    expect(verdict(sample(25, 40), sample(25, 120))).toBe('slower')
    expect(verdict(sample(25, 120), sample(25, 40))).toBe('faster')
  })

  test('too few requests are reported as unknown, not as unchanged', () => {
    expect(verdict(sample(8, 40), sample(8, 400))).toBe('unsure')
    expect(verdict(EMPTY_SAMPLE, sample(500, 40))).toBe('unsure')
    expect(verdict(sample(25, 40, { sigma: 0.8 }), sample(25, 55, { sigma: 0.8 }))).toBe('unsure')
  })

  test('a small difference is not a change, even with enough requests to measure it', () => {
    expect(verdict(sample(50_000, 100), sample(50_000, 108))).toBe('same')
    expect(verdict(sample(5_000, 1), sample(5_000, 3))).not.toBe('slower')
  })

  test('the time that people see has to change too, and not only the average behind it', () => {
    const streams = { ...sample(200, 40, { sigma: 2 }), p95: 295_000 }
    expect(verdict(streams, { ...streams, logMean: Math.log(120), p95: 295_020 })).toBe('unsure')
  })

  test('a route whose speed goes up and down by itself needs more time, not more requests, to be slower', () => {
    const wild = { swings: 0.1, settled: null }
    const soon = { ...sample(5_000, 80), periods: 1 }
    expect(verdict(sample(5_000, 40), soon)).toBe('slower')
    expect(verdict(sample(5_000, 40), soon, wild)).toBe('unsure')
    expect(verdict(sample(5_000, 40), { ...soon, periods: 24 }, wild)).toBe('slower')
  })

  test('a route that is on its way back to its usual speed is not slower', () => {
    const towards = (ms: number) => ({ swings: 0, settled: Math.log(ms) })
    expect(verdict(sample(200, 40), sample(200, 80), towards(42))).toBe('unsure')
    expect(verdict(sample(200, 40), sample(200, 80), towards(70))).toBe('slower')
  })

  test('failing more often matters more than a change in time', () => {
    expect(verdict(sample(200, 40), sample(200, 120, { failures: 30 }))).toBe('errors')
  })

  test('a single failure in the first few requests is not an issue yet', () => {
    expect(verdict(sample(400, 40, { failures: 4 }), sample(3, 40, { failures: 1 }))).toBe('unsure')
    expect(verdict(sample(400, 40, { failures: 4 }), sample(400, 40, { failures: 7 }))).toBe('same')
  })

  test('names the layer whose time changed the most, with the difference', () => {
    expect(compareSamples(sample(100, 40), sample(100, 120))).toMatchObject({
      topLayer: 'db',
      topLayerDelta: 80,
    })
  })
})

describe('deciding whether a route has recovered', () => {
  test('a route is back to its usual speed once it is certainly less than 20% slower', () => {
    expect(isSpeedBack(sample(500, 40), sample(200, 41), 0)).toBe(true)
    expect(isSpeedBack(sample(500, 40), sample(200, 55), 0)).toBe(false)
    expect(isSpeedBack(sample(500, 40), sample(10, 40), 0)).toBe(false)
  })

  test('a fast moment of a route whose speed goes up and down by itself does not end its issue', () => {
    expect(isSpeedBack(sample(500, 40), { ...sample(200, 41), periods: 1 }, 0.1)).toBe(false)
  })

  test('failures are over when most of the increase is certainly gone', () => {
    const [before, worst] = [sample(400, 40), sample(100, 40, { failures: 30 })]
    expect(isFailingOver(before, worst, sample(60, 40))).toBe(true)
    expect(isFailingOver(before, worst, sample(8, 40))).toBe(false)
    expect(isFailingOver(before, worst, sample(400, 40, { failures: 30 }))).toBe(false)
  })

  test('a small increase needs many good requests before it is over', () => {
    const [before, worst] = [sample(2_000, 40), sample(2_000, 40, { failures: 60 })]
    expect(isFailingOver(before, worst, sample(60, 40))).toBe(false)
    expect(isFailingOver(before, worst, sample(600, 40))).toBe(true)
  })
})

describe('the periods to compare', () => {
  const HOUR = 3_600_000
  const deployedAt = 1_000 * HOUR

  test('a wide period stops at the neighboring deploy, so issues of other deploys do not leak in', () => {
    const [near, wide] = compareWindows(deployedAt, [deployedAt - 5 * HOUR, deployedAt + 9 * HOUR], Infinity)
    expect([near?.from, near?.to]).toEqual([deployedAt - 2 * HOUR, deployedAt + 2 * HOUR])
    expect([wide?.from, wide?.to]).toEqual([deployedAt - 5 * HOUR, deployedAt + 9 * HOUR])
  })

  test('there is no wide period when it cannot grow, and it never reads past the current time', () => {
    const now = deployedAt + HOUR
    expect(compareWindows(deployedAt, [deployedAt - HOUR], now)).toEqual([
      expect.objectContaining({ from: deployedAt - 2 * HOUR, to: now }),
    ])
  })
})

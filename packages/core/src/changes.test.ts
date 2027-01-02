import { describe, expect, test } from 'bun:test'
import { changesOf, NO_PERIOD, type Period } from './changes'

/** The same numbers on every run */
function randomFrom(seed: number) {
  let state = seed
  return () => {
    state = (state * 48_271) % 2_147_483_647
    return state / 2_147_483_647
  }
}

/** A period of an app that always takes as long and fails as often */
function period(random: () => number, { count = 1000, failing = 0.005, ms = 40 } = {}): Period {
  const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random())
  const total = Math.round(count + Math.sqrt(count) * normal())
  const times = Array.from({ length: total }, () => ms * Math.exp(0.6 * normal())).toSorted((a, b) => a - b)
  const at = (level: number) => times[Math.floor(total * level)]!
  return {
    count: total,
    failures: times.filter(() => random() < failing).length,
    p95: at(0.95),
    aroundP95: [at(0.925), at(0.975)],
  }
}

const SAME = { count: 'same', errorRate: 'same', p95: 'same' } as const

describe('two periods of the same healthy app', () => {
  test.each([50, 300, 1000, 5000])('look the same with %i requests, except once in many', (count) => {
    const random = randomFrom(count)
    const RUNS = 300
    const changes = Array.from({ length: RUNS }, () =>
      changesOf(period(random, { count }), period(random, { count })),
    )
    for (const key of ['count', 'errorRate', 'p95'] as const)
      expect(changes.filter((found) => found[key] !== 'same').length / RUNS).toBeLessThan(0.03)
  })

  test('look the same with a single request, and with none that failed', () => {
    const one = { count: 1, failures: 0, p95: 40, aroundP95: [40, 40] }
    expect(changesOf(one, { ...one, p95: 400, aroundP95: [400, 400] })).toEqual(SAME)
    expect(changesOf(one, { ...one, failures: 1 })).toEqual(SAME)
  })
})

describe('a real change', () => {
  const usual = period(randomFrom(1))

  test('shows in the number that changed, in the direction it went', () => {
    const failing = period(randomFrom(2), { failing: 0.03 })
    expect(changesOf(usual, failing)).toEqual({ ...SAME, errorRate: 'up' })
    expect(changesOf(failing, usual)).toEqual({ ...SAME, errorRate: 'down' })
    const slow = period(randomFrom(3), { ms: 60 })
    expect(changesOf(usual, slow)).toEqual({ ...SAME, p95: 'up' })
    expect(changesOf(slow, usual)).toEqual({ ...SAME, p95: 'down' })
    expect(changesOf(usual, period(randomFrom(4), { count: 1500 }))).toEqual({ ...SAME, count: 'up' })
  })

  test('is not worth showing when it is tiny, however many requests prove it', () => {
    const many = { count: 10_000_000, failures: 100_000, p95: 100, aroundP95: [90, 110] }
    expect(changesOf(many, { ...many, count: 10_200_000, failures: 104_000, p95: 103 })).toEqual(SAME)
  })

  test('is also an app that went silent', () => {
    expect(changesOf(usual, NO_PERIOD)).toEqual({ ...SAME, count: 'down' })
  })
})

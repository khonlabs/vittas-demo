import { expect, test } from 'bun:test'
import type { TrafficCondition } from '@vittas/contracts'
import { type AlertPoint, incidentsOf, readingOf } from './alert'

/*
 * Proves what the certainty of a rule was chosen for. Each test lets an app run for months in which every request fails
 * by chance, with the same numbers every time.
 */

const MINUTE = 60_000
const DAY = 24 * 60
const RULE: TrafficCondition = {
  metric: 'errorRate',
  threshold: 5,
  windowMinutes: 15,
  environment: null,
  routeId: null,
}

/** mulberry32. The numbers of a run depend only on the seed, so a test never fails by accident. */
function randomFrom(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
  }
}

type Traffic = { perWindow: number; minutes: number; failing: (minute: number) => number }
type Minute = { requests: number; affected: number }

/** Requests come at any moment of the day, so some minutes have more than others */
function trafficOf({ perWindow, minutes, failing }: Traffic, random: () => number): Minute[] {
  const total = Math.round((perWindow / RULE.windowMinutes) * minutes)
  const traffic = Array.from({ length: minutes }, () => ({ requests: 0, affected: 0 }))
  for (let request = 0; request < total; request++) {
    const at = Math.floor(random() * minutes)
    traffic[at]!.requests++
    if (random() < failing(at)) traffic[at]!.affected++
  }
  return traffic
}

/** What the rule sees at every minute */
function pointsOf(traffic: Minute[]): AlertPoint[] {
  const window = { requests: 0, affected: 0 }
  return traffic.map(({ requests, affected }, minute) => {
    const left = traffic[minute - RULE.windowMinutes]
    window.requests += requests - (left?.requests ?? 0)
    window.affected += affected - (left?.affected ?? 0)
    return { ts: minute * MINUTE, reading: readingOf(RULE, { ...window, p95: null }) }
  })
}

test.each([3, 20, 25, 40, 75, 150, 300])(
  'an app that always fails 2% of %i requests per window gets at most one false alert a month',
  (perWindow) => {
    const months = 3
    const traffic = { perWindow, minutes: months * 30 * DAY, failing: () => 0.02 }
    const incidents = incidentsOf(pointsOf(trafficOf(traffic, randomFrom(perWindow))))
    expect(incidents.length / months).toBeLessThanOrEqual(1)
  },
)

const OUTAGE_AT = 30
/** How many minutes after the start of an outage the rule alerts, in the middle of 200 runs */
function minutesToAlert({ perWindow, percent }: { perWindow: number; percent: number }) {
  const random = randomFrom(perWindow)
  const failing = (minute: number) => (minute < OUTAGE_AT ? 0.01 : percent / 100)
  const delays = Array.from({ length: 200 }, () => {
    const points = pointsOf(trafficOf({ perWindow, minutes: 120, failing }, random))
    const alerted = incidentsOf(points).find(({ start }) => start >= OUTAGE_AT * MINUTE)
    return alerted ? alerted.start / MINUTE - OUTAGE_AT + 1 : Infinity
  })
  return delays.toSorted((a, b) => a - b)[100]
}

test.each([
  { perWindow: 3, percent: 100, within: 15 },
  { perWindow: 10, percent: 100, within: 8 },
  { perWindow: 40, percent: 100, within: 5 },
  { perWindow: 40, percent: 50, within: 8 },
  { perWindow: 150, percent: 100, within: 3 },
  { perWindow: 150, percent: 20, within: 12 },
  { perWindow: 1000, percent: 20, within: 8 },
])(
  'when $percent% of $perWindow requests per window start to fail, the rule alerts within $within minutes',
  ({ within, ...outage }) => {
    expect(minutesToAlert(outage)).toBeLessThanOrEqual(within)
  },
)

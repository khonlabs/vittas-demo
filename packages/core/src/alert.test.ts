import { expect, test } from 'bun:test'
import type { AlertReading, Issue, TrafficCondition } from '@vittas/contracts'
import {
  type AlertPoint,
  describeCondition,
  describeCounted,
  formatAlertValue,
  incidentsOf,
  isAbout,
  readingOf,
} from './alert'

const MIN = 60_000
const ALL = { environment: null, routeId: null }
const FAILING: TrafficCondition = { metric: 'errorRate', threshold: 5, windowMinutes: 15, ...ALL }
const SLOW: TrafficCondition = { metric: 'p95', threshold: 300, windowMinutes: 15, ...ALL }

const LIMIT = 300
/** One value per minute, which is certain as soon as it is above the limit */
const everyMinute = (...values: (number | null)[]): AlertPoint[] =>
  values.map((value, minute) => ({
    ts: minute * MIN,
    reading: value === null ? null : { value, verdict: value > LIMIT ? 'above' : 'below' },
  }))
const repeat = <T>(times: number, value: T): T[] => Array.from({ length: times }, () => value)

test('an incident starts when the value goes over the limit and ends when it started being normal again', () => {
  const points = everyMinute(100, 300, 301, 500, 400, ...repeat(6, 200))
  expect(incidentsOf(points)).toEqual([{ start: 2 * MIN, end: 5 * MIN, peak: 500 }])
})

test('a value that swings around the limit is one incident', () => {
  const points = everyMinute(...repeat(5, [400, 200, 200, 200]).flat())
  expect(incidentsOf(points)).toEqual([{ start: 0, end: null, peak: 400 }])
})

test('a period without data neither ends nor starts an incident', () => {
  expect(incidentsOf(everyMinute(...repeat(30, null)))).toEqual([])
  expect(incidentsOf(everyMinute(400, ...repeat(30, null)))).toMatchObject([{ end: null }])
  // Normal before and after the unknown period, so the time counts as continuous
  expect(incidentsOf(everyMinute(400, 200, null, null, null, null, 200))).toMatchObject([{ end: MIN }])
})

test('a value that may be above the limit by chance neither starts nor ends an incident', () => {
  const unsure: AlertReading = { value: 400, verdict: 'unsure' }
  const maybe = (from: number, times: number): AlertPoint[] =>
    repeat(times, unsure).map((reading, minute) => ({ ts: (from + minute) * MIN, reading }))
  expect(incidentsOf(maybe(0, 30))).toEqual([])
  expect(incidentsOf([...everyMinute(400), ...maybe(1, 30)])).toMatchObject([{ end: null }])
})

test('evaluating step by step from an open incident gives the same result as all at once', () => {
  const values = [400, 200, 200, 350, 900, ...repeat(7, 100), 310, 100, null, ...repeat(8, 100), 700]
  const points = everyMinute(...values)
  const saved: ReturnType<typeof incidentsOf> = []
  for (let now = 1; now <= points.length; now++) {
    const last = saved.at(-1)
    const since = last ? (last.end ?? last.start) : -1
    const open = last?.end === null ? saved.pop() : undefined
    const seen = points.slice(0, now).filter(({ ts }) => ts > since)
    saved.push(...incidentsOf(seen, open))
  }
  expect(saved).toEqual(incidentsOf(points))
  expect(saved).toHaveLength(3)
})

test('a few requests are enough when nearly all of them fail, and many are needed when only some do', () => {
  const verdict = (affected: number, requests: number) =>
    readingOf(FAILING, { requests, affected, p95: null })?.verdict
  expect(verdict(1, 1)).toBe('unsure')
  expect(verdict(2, 2)).toBe('unsure')
  expect(verdict(3, 3)).toBe('above')
  expect(verdict(4, 5)).toBe('above')
  expect(verdict(2, 31)).toBe('unsure')
  expect(verdict(8, 31)).toBe('above')
  expect(verdict(200, 2000)).toBe('above')
  expect(verdict(1, 31)).toBe('below')
  expect(verdict(0, 0)).toBeUndefined()
})

test('a response time is judged by how many requests were too slow, and shown as the time itself', () => {
  expect(readingOf(SLOW, { requests: 30, affected: 2, p95: 900 })).toEqual({
    value: 900,
    verdict: 'unsure',
    counted: { requests: 30, affected: 2 },
  })
  expect(readingOf(SLOW, { requests: 30, affected: 10, p95: 900 })?.verdict).toBe('above')
  // The slowest 5% may be slower than the limit
  expect(readingOf(SLOW, { requests: 100, affected: 5, p95: 290 })?.verdict).toBe('below')
})

test('a rule about new issues is only about the kinds, the environment and the route it names', () => {
  const issue: Pick<Issue, 'kind' | 'environment' | 'routeId'> = {
    kind: 'error',
    environment: 'production',
    routeId: 'r1',
  }
  const condition = { metric: 'newIssue', kinds: ['error'], ...ALL } as const
  const about = (own: object) => isAbout({ ...condition, kinds: ['error'], ...own }, issue)
  expect(about({})).toBe(true)
  expect(about({ environment: 'production', routeId: 'r1' })).toBe(true)
  expect(about({ kinds: ['repeated_query'] })).toBe(false)
  expect(about({ environment: 'staging' })).toBe(false)
  expect(about({ routeId: 'r2' })).toBe(false)
})

test('a condition reads as a sentence, in the words of the pages', () => {
  const everyKind = [
    'error',
    'error_rate_regression',
    'latency_regression',
    'repeated_query',
    'slow_dependency',
  ] as const
  expect(describeCondition({ metric: 'newIssue', kinds: [...everyKind], ...ALL })).toBe('Every new issue')
  expect(describeCondition({ metric: 'newIssue', kinds: ['latency_regression', 'error'], ...ALL })).toBe(
    'New issues: Error, Slower',
  )
  expect(describeCondition(SLOW)).toBe('Response time above 300 ms over 15 minutes')
  expect(describeCondition({ metric: 'down' })).toBe('An address is down')
  expect(describeCounted(FAILING, { requests: 31, affected: 2 })).toBe('2 of 31 requests failed')
  expect(describeCounted(SLOW, { requests: 1, affected: 1 })).toBe('1 of 1 request took too long')
})

test('a failure rate has a decimal only when it says something', () => {
  const rates = [0, 0.4, 5, 5.25, 18.4]
  expect(rates.map((rate) => formatAlertValue('errorRate', rate))).toEqual([
    '0%',
    '0.4%',
    '5%',
    '5.3%',
    '18%',
  ])
})

import { describe, expect, test } from 'bun:test'
import type { Insight } from '@vittas/contracts'
import { type EarlierDay, type Signs, situationOf, USUAL_DAYS, type WorkNow } from './situation'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.UTC(2027, 0, 4, 14)

/** `count` a minute for the last `minutes`, of which `failures` failed, until `endedAgo` minutes ago */
const each = (count: number, failures: number, minutes: number, endedAgo = 0) =>
  Array.from({ length: minutes }, (_, i) => ({
    ts: NOW - (endedAgo + minutes - i) * MINUTE,
    count,
    failures,
  }))

const requests = (latest: WorkNow['latest'], rest: Partial<WorkNow> = {}): WorkNow => ({
  work: 'requests',
  latest,
  lastAt: latest.at(-1)?.ts ?? NOW - 3 * HOUR,
  earlier: [],
  ...rest,
})

/** What an app got at this time on each of the last 28 days, by how many days ago that was */
const earlierDays = (countOn: (daysAgo: number) => number, days = 28): EarlierDay[] =>
  Array.from({ length: days }, (_, i) => ({ daysAgo: i + 1, count: countOn(i + 1) }))

const HEALTHY = requests(each(20, 0, 60))
const look = (signs: Partial<Signs>) =>
  situationOf(
    {
      outages: [],
      work: [HEALTHY],
      isSample: false,
      insights: [],
      issues: { count: 0, urgent: 0, broken: 0 },
      firing: 0,
      unchecked: null,
      ...signs,
    },
    NOW,
  )

const SLOWER = { deploy: { id: 'd1' }, route: { routeId: 'r1' } } as Insight
const DOWN = { url: 'https://api.example.com/health', since: NOW - HOUR }

test('a project with healthy traffic and nothing open is fine', () => {
  expect(look({})).toEqual({ kind: 'fine', silence: null })
})

test('the worst of everything that is wrong is the one thing it says', () => {
  const everything = {
    outages: [DOWN],
    work: [requests(each(20, 20, 10)), requests([], { work: 'jobs', earlier: earlierDays(() => 50) })],
    insights: [SLOWER],
    issues: { count: 3, urgent: 1, broken: 1 },
    firing: 2,
    unchecked: { why: 'stopped' as const, since: NOW - HOUR },
  }
  const [failing, silent] = everything.work
  expect(look(everything).kind).toBe('down')
  expect(look({ ...everything, outages: [] })).toMatchObject({ kind: 'failing', share: 'most' })
  const without = (rest: Partial<Signs>) => look({ ...everything, outages: [], ...rest }).kind
  expect(without({ work: [silent!], unchecked: null })).toBe('silent')
  expect(without({ work: [HEALTHY] })).toBe('regressed')
  expect(without({ work: [requests(each(20, 5, 10))], insights: [] })).toBe('failing')
  expect(without({ work: [HEALTHY], insights: [] })).toBe('issues')
  const calm = { work: [HEALTHY], insights: [], issues: { count: 1, urgent: 0, broken: 0 } }
  expect(without(calm)).toBe('alerts')
  expect(without({ ...calm, firing: 0 })).toBe('unchecked')
  expect(without({ ...calm, firing: 0, unchecked: null })).toBe('fine')
  expect(failing!.work).toBe('requests')
})

describe('failures', () => {
  test('an old regression does not hide that all requests fail now', () => {
    expect(look({ work: [requests(each(20, 20, 10))], insights: [SLOWER] })).toEqual({
      kind: 'failing',
      share: 'most',
      work: 'requests',
      minutes: 1,
      count: 20,
      failures: 20,
    })
  })

  test('1 failed request of 3 is no outage, and not called fine either', () => {
    const latest = [
      { ts: NOW - 50 * MINUTE, count: 2, failures: 0 },
      { ts: NOW - 20 * MINUTE, count: 1, failures: 1 },
    ]
    expect(look({ work: [requests(latest)] })).toEqual({
      kind: 'unsure',
      work: 'requests',
      minutes: 50,
      count: 3,
      failures: 1,
    })
  })

  test('an app with few requests is judged by its last hour', () => {
    const latest = Array.from({ length: 10 }, (_, i) => ({
      ts: NOW - (60 - i * 6) * MINUTE,
      count: 1,
      failures: 1,
    }))
    expect(look({ work: [requests(latest)] })).toMatchObject({ kind: 'failing', share: 'most' })
  })

  test('an outage is over as soon as the latest requests are fine again', () => {
    const during = each(20, 20, 30, 2)
    expect(look({ work: [requests(during)] })).toMatchObject({ kind: 'failing', share: 'most' })
    expect(look({ work: [requests([...during, ...each(70, 0, 2)])] }).kind).toBe('fine')
  })

  test('some failing requests are told apart from most of them', () => {
    expect(look({ work: [requests(each(20, 4, 30))] })).toMatchObject({ kind: 'failing', share: 'some' })
  })

  test('failing jobs count on their own, and are not hidden by many healthy requests', () => {
    const jobs = requests(each(2, 2, 20), { work: 'jobs' })
    expect(look({ work: [HEALTHY, jobs] })).toMatchObject({ kind: 'failing', share: 'most', work: 'jobs' })
  })
})

describe('silence', () => {
  const silent = (earlier: EarlierDay[], rest: Partial<Signs> = {}) =>
    look({ work: [requests([], { earlier })], ...rest })
  const since = NOW - 3 * HOUR

  test('an app that always has requests at this time went silent', () => {
    expect(silent(earlierDays((daysAgo) => 1000 + daysAgo))).toEqual({
      kind: 'silent',
      work: 'requests',
      since,
      usual: 1014,
      minutes: 180,
    })
  })

  test('what failed before the silence does not hide it', () => {
    const work = requests(each(20, 20, 10, 20), { earlier: earlierDays(() => 400) })
    expect(look({ work: [work] }).kind).toBe('silent')
  })

  test('an app that is quiet every night, or every time on this weekday, is fine', () => {
    const fine = { kind: 'fine', silence: { work: 'requests', since } }
    expect(silent(earlierDays(() => 0))).toMatchObject(fine)
    expect(silent(earlierDays((daysAgo) => (daysAgo % 7 === 0 ? 0 : 900)))).toMatchObject(fine)
  })

  test('an app that is only used now and then is not missed', () => {
    expect(silent(earlierDays((daysAgo) => (daysAgo % 2 ? 40 : 0))).kind).toBe('fine')
    expect(silent(earlierDays(() => 4)).kind).toBe('fine')
  })

  test('an app that works on 5 days of the week is missed on a Monday', () => {
    const weekdays = earlierDays((daysAgo) => (daysAgo % 7 === 1 || daysAgo % 7 === 2 ? 0 : 300))
    expect(silent(weekdays).kind).toBe('silent')
  })

  test('in its first weeks nobody knows what is normal, so it only says since when it is silent', () => {
    for (const days of [1, 5, 7, 20])
      expect(silent(earlierDays(() => 900, days))).toEqual({
        kind: 'quiet',
        silence: { work: 'requests', since },
      })
  })

  /** An app that was used on the days that `uses` says, counted back from today, and not once since the last of them */
  const stopped = (uses: boolean[]) => {
    const silentDays = uses.indexOf(true)
    const from = Math.max(1, silentDays)
    const earlier = uses
      .map((used, daysAgo) => ({ daysAgo, count: used ? 300 : 0 }))
      .slice(from, from + USUAL_DAYS)
    const lastAt = NOW - Math.max(3 * HOUR, silentDays * DAY)
    return look({ work: [requests([], { earlier, lastAt })] }).kind
  }
  const daily = (silentDays: number, days: number) => [
    ...Array<boolean>(silentDays).fill(false),
    ...Array<boolean>(days).fill(true),
  ]

  test('an app that stopped for good is missed, also when it is new', () => {
    expect(stopped(daily(1, 28))).toBe('silent')
    expect(stopped(daily(3, 14))).toBe('silent')
    expect(stopped(daily(6, 7))).toBe('silent')
    expect(stopped(daily(25, 28))).toBe('silent')
  })

  test('an app that stopped on a workday is still missed on the weekend', () => {
    // It is Monday, so the last three days began on Friday, Saturday and Sunday
    const isWorkday = (daysAgo: number) => ![1, 2].includes(daysAgo % 7)
    const workdays = Array.from({ length: 35 }, (_, daysAgo) => daysAgo > 3 && isWorkday(daysAgo))
    expect(stopped(workdays)).toBe('silent')
  })

  test('a quiet day within eight weeks is enough to wait for a second one', () => {
    const quietOnce = (daysAgo: number) => Array.from({ length: 70 }, (_, ago) => ago > 0 && ago !== daysAgo)
    expect(stopped(quietOnce(50))).not.toBe('silent')
    expect(stopped([false, ...quietOnce(50)])).toBe('silent')
    expect(stopped(quietOnce(60))).toBe('silent')
  })

  /** In how many of its silences an app that is used on random days counts as stopped */
  const missedOf = (used: number, age: number) => {
    let state = 7
    const random = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647
    const silences = Array.from({ length: 5000 }, () => [
      false,
      ...Array.from({ length: age - 1 }, () => random() < used),
      true,
    ])
    return silences.filter((uses) => stopped(uses) === 'silent').length / silences.length
  }

  test('an app that is used on random days is missed in fewer than 1 of 100 silences, from its first day on', () => {
    for (const used of [0.3, 0.5, 0.8])
      for (const age of [1, 3, 7, 14, 21, 28, 60])
        expect(missedOf(used, age), `${used} of days, ${age} days old`).toBeLessThan(0.01)
  })

  test('an app that is used on 9 of 10 days is hardly ever missed once it is eight weeks old', () => {
    expect(missedOf(0.9, 60)).toBeLessThan(0.015)
  })

  test('a few minutes without a request are no silence', () => {
    const work = requests(each(20, 0, 10, 3), { earlier: earlierDays(() => 900) })
    expect(look({ work: [work] }).kind).toBe('fine')
  })

  test('jobs that stopped are missed while requests go on, and jobs that only run at night are not', () => {
    const jobs = (earlier: EarlierDay[]) => look({ work: [HEALTHY, requests([], { work: 'jobs', earlier })] })
    expect(jobs(earlierDays(() => 60))).toMatchObject({ kind: 'silent', work: 'jobs' })
    expect(jobs(earlierDays(() => 0))).toEqual({ kind: 'fine', silence: null })
    expect(jobs([])).toEqual({ kind: 'fine', silence: null })
  })

  test('sample data that has ended is no silence', () => {
    expect(
      silent(
        earlierDays(() => 900),
        { isSample: true },
      ),
    ).toEqual({ kind: 'fine', silence: null })
  })

  test('with a full disk or while Vittas itself stopped, silence says nothing about the app', () => {
    const daily = earlierDays(() => 900)
    for (const why of ['disk', 'stopped'] as const) {
      const unchecked = { why, since: NOW - HOUR }
      expect(silent(daily, { unchecked })).toEqual({ kind: 'unchecked', ...unchecked })
      expect(silent([], { unchecked })).toEqual({ kind: 'unchecked', ...unchecked })
      expect(look({ work: [], unchecked })).toEqual({ kind: 'unchecked', ...unchecked })
    }
    // The rest of Vittas still sees that nothing comes in
    for (const why of ['offline', 'behind'] as const)
      expect(silent(daily, { unchecked: { why, since: NOW - HOUR } })).toMatchObject({
        kind: 'silent',
      })
  })

  test('the failures before the disk was full say nothing about now', () => {
    const unchecked = { why: 'disk' as const, since: NOW - 30 * MINUTE }
    const failedBefore = requests(
      each(20, 20, 10).map((minute) => ({ ...minute, ts: minute.ts - 30 * MINUTE })),
    )
    expect(look({ work: [failedBefore], unchecked })).toEqual({ kind: 'unchecked', ...unchecked })
    expect(look({ work: [requests(each(20, 20, 10))], unchecked })).toMatchObject({ kind: 'failing' })
  })

  test('a project that never got anything is not called fine', () => {
    expect(look({ work: [] })).toEqual({ kind: 'quiet', silence: null })
  })
})

test('a healthy app hardly ever looks as if requests were failing', () => {
  // The same numbers on every run
  let state = 7
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647
  const looks = 3000
  for (const perMinute of [0.3, 2, 20, 200]) {
    let failing = 0
    for (let i = 0; i < looks; i++) {
      const latest = Array.from({ length: 60 }, (_, minute) => {
        const count = Math.floor(perMinute * 2 * random() + random())
        const failures = Array.from({ length: count }, random).filter((draw) => draw < 0.01).length
        return { ts: NOW - (60 - minute) * MINUTE, count, failures }
      }).filter(({ count }) => count > 0)
      if (latest.length > 0 && look({ work: [requests(latest, { lastAt: NOW })] }).kind === 'failing')
        failing++
    }
    expect({ perMinute, isRare: failing / looks < 0.003, failing }).toMatchObject({ isRare: true })
  }
})

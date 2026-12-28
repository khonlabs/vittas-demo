import { describe, expect, test } from 'bun:test'
import { deployAt, lastDeployThatRan, runningVersion, sameDeploy, takeoverFrom } from './deploys'

const MINUTE = 60_000

/** Times are in minutes */
const deploys = (...list: [version: string, ts: number][]) =>
  list.map(([version, minute], i) => ({
    version,
    previousVersion: list[i - 1]?.[0] ?? null,
    ts: minute * MINUTE,
  }))
const seen = (...list: [version: string, firstSeen: number, lastSeen: number][]) =>
  list.map(([version, firstSeen, lastSeen]) => ({
    service: 'shop',
    environment: 'production',
    version,
    firstSeen: firstSeen * MINUTE,
    lastSeen: lastSeen * MINUTE,
  }))

test('the same version right before or after is the same deploy, and after another version it is a new one', () => {
  const history = deploys(['1', 0], ['2', 10])
  const found = (version: string, minute: number) => sameDeploy(history, { version, ts: minute * MINUTE })
  expect(found('2', 12)).toBe(history[1])
  // CI says when the deploy started, which is before the first request
  expect(found('2', 9)).toBe(history[1])
  expect(found('1', 12)).toBeUndefined()
})

test('a request ran on the latest deploy of its version, or on the one that CI reported a little later', () => {
  const history = deploys(['1', 0], ['2', 10], ['1', 20])
  const at = (version: string, minute: number) => deployAt(history, { version, ts: minute * MINUTE })
  expect(at('1', 12)).toBe(history[0])
  expect(at('1', 25)).toBe(history[2])
  expect(at('2', 9)).toBe(history[1])
  expect(at('3', 25)).toBeUndefined()
  // Without a version, time has to tell
  expect(at('', 12)).toBe(history[1])
  expect(at('', -1)).toBeUndefined()
})

test('a request from before a rollback never ran on that rollback', () => {
  // The first version of a service is not listed as a deploy
  const [, ...listed] = deploys(['1', 0], ['2', 10], ['1', 20])
  const at = (version: string, minute: number) => deployAt(listed, { version, ts: minute * MINUTE })
  expect(at('1', 5)).toBeUndefined()
  // Version 2 has started, but not on every machine
  expect(at('1', 11)).toBeUndefined()
  expect(at('1', 20)).toBe(listed[1])
  expect(at('2', 9)).toBe(listed[0])
})

test('the version that runs is the one deployed last, of those that still answer', () => {
  const history = deploys(['1', 0], ['2', 10], ['release-3', 20])
  expect(runningVersion(seen(['1', 0, 30], ['2', 10, 28]), history)).toEqual({
    version: '2',
    since: 10 * MINUTE,
  })
  expect(runningVersion(seen(['1', 0, 30], ['2', 10, 20]), history)).toEqual({ version: '1', since: 0 })
  // An app that says no version may run any of them, so the last one that CI reported counts
  expect(runningVersion(seen(['1', 0, 5], ['', 10, 30]), history)).toEqual({
    version: 'release-3',
    since: 20 * MINUTE,
  })
})

test('a deploy that no request ran on yet is not the last one', () => {
  const history = deploys(['1', 0], ['2', 10], ['release-3', 20], ['1', 30])
  expect(lastDeployThatRan(history, seen(['1', 0, 25], ['2', 10, 29]))).toBe(history[1])
  expect(lastDeployThatRan(history, seen(['1', 0, 31], ['2', 10, 29]))).toBe(history[3])
})

describe('when an older version takes over from the one deployed last', () => {
  /** Requests per minute, one group of digits for each period: how long, then how many on version 1 and on version 2 */
  const minutes = (...periods: [minutes: number, onOne: number, onTwo: number][]) => {
    let minute = 0
    return periods.flatMap(([length, onOne, onTwo]) =>
      Array.from({ length }, () => {
        minute += MINUTE
        return [
          { minute, version: '1', requests: onOne },
          { minute, version: '2', requests: onTwo },
        ].filter(({ requests }) => requests > 0)
      }).flat(),
    )
  }
  const takeover = (...periods: Parameters<typeof minutes>) => takeoverFrom('2', minutes(...periods))

  test('it is a rollback once only the older one answers for a while', () => {
    const rollback = (minutesAlone: number) =>
      takeover([3, 5, 5], [30, 0, 10], [2, 5, 5], [minutesAlone, 10, 0])
    expect(rollback(6)).toMatchObject({ version: '1', before: { from: 4 * MINUTE, to: 33 * MINUTE } })
    expect(rollback(4)).toBeNull()
  })

  test('a deploy that replaces instances one by one is no rollback', () => {
    expect(takeover([10, 5, 5], [30, 0, 10])).toBeNull()
    // Cancelled before the new version was alone
    expect(takeover([10, 5, 5], [30, 10, 0])).toBeNull()
  })

  test('the end of a canary release is no rollback, because the older version never stopped', () => {
    expect(takeover([240, 95, 5], [60, 100, 0])).toBeNull()
  })

  test('a quiet service needs enough requests, because a few in a row on one version are chance', () => {
    expect(takeover([10, 0, 1], [10, 1, 0])).toBeNull()
    expect(takeover([20, 0, 1], [20, 1, 0])).toMatchObject({ version: '1' })
    // Two versions side by side, one request a minute, each on either one
    const mixed = Array.from({ length: 2_000 }, (_, i) => ((i * 7_919) % 13) % 2 === 0)
    expect(
      takeoverFrom(
        '2',
        mixed.map((isOne, i) => ({ minute: i * MINUTE, version: isOne ? '1' : '2', requests: 1 })),
      ),
    ).toBeNull()
  })
})

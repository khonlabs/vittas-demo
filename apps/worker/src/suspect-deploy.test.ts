import { describe, expect, test } from 'bun:test'
import type { Deploy } from '@vittas/contracts'
import { cameLater, candidateOf, type Shares, suspectDeployOf } from './suspect-deploy'

const HOUR = 60 * 60_000
const START = Date.UTC(2026, 11, 25)

const deploy = (version: string, hour: number): Deploy => ({
  id: version,
  service: 'shop',
  environment: 'production',
  version,
  previousVersion: null,
  ts: START + hour * HOUR,
  source: 'detected',
  commit: null,
  message: null,
  author: null,
  filesChanged: [],
})
const DEPLOYS = [deploy('1.2.0', 20), deploy('1.1.0', 10)]

const candidateAt = (hour: number, version = '', absentSince = 0) =>
  candidateOf({ at: START + hour * HOUR, version, absentSince: START + absentSince * HOUR }, DEPLOYS)
const versionAt = (...args: Parameters<typeof candidateAt>) => candidateAt(...args)?.deploy.version

test('a problem may come from the latest deploy before it', () => {
  expect(versionAt(9)).toBeUndefined()
  expect(versionAt(11)).toBe('1.1.0')
  expect(versionAt(21)).toBe('1.2.0')
})

test('uses the version of the machine that failed when it is known, even if a newer one is already running', () => {
  expect(versionAt(20.5, '1.1.0', -20)).toBe('1.1.0')
  expect(versionAt(20.5, '1.0.0')).toBeUndefined()
  expect(versionAt(19.9, '1.2.0')).toBe('1.2.0')
})

test('a deploy from more than a day ago is no candidate', () => {
  expect(versionAt(43, '', -100)).toBe('1.2.0')
  expect(versionAt(45, '', -100)).toBeUndefined()
})

test('only the time since the deploy before it says how long the problem was absent', () => {
  expect(candidateAt(21)?.quietSince).toBe(START + 10 * HOUR)
  expect(candidateAt(21, '', 15)?.quietSince).toBe(START + 15 * HOUR)
  expect(candidateAt(11, '', 2)?.quietSince).toBe(START + 2 * HOUR)
})

test('a problem that was there before the deploy does not come from it', () => {
  expect(versionAt(21, '', 20)).toBeUndefined()
  expect(versionAt(21, '', 20.5)).toBeUndefined()
})

test('a problem counts for the deploy when it starts within a twentieth of the time that the version before it ran', async () => {
  const suspectAt = async (hour: number, shares: Partial<Shares> = {}) => {
    const none = { count: 0, failures: 0 }
    const appearance = { at: START + hour * HOUR, version: '', absentSince: START }
    return (
      await suspectDeployOf(appearance, DEPLOYS, async () => ({ atFirst: none, since: none, ...shares }))
    )?.version
  }
  expect(await suspectAt(20.4)).toBe('1.2.0')
  expect(await suspectAt(21)).toBeUndefined()
  // The first requests can still show that something else started it
  const shares = { atFirst: { count: 180, failures: 0 }, since: { count: 60, failures: 50 } }
  expect(await suspectAt(20.4, shares)).toBeUndefined()
})

describe('whether the first requests after a deploy were still fine', () => {
  const share = (failures: number, count: number) => ({ failures, count })

  test('a problem that started after many good requests came later', () => {
    expect(cameLater({ atFirst: share(0, 180), since: share(12, 60) })).toBe(true)
    expect(cameLater({ atFirst: share(2, 180), since: share(60, 60) })).toBe(true)
  })

  test('a problem in one of the first requests came with the deploy', () => {
    expect(cameLater({ atFirst: share(0, 0), since: share(60, 60) })).toBe(false)
    expect(cameLater({ atFirst: share(0, 6), since: share(12, 120) })).toBe(false)
  })

  test('a rare problem says nothing, because it is absent from most requests anyway', () => {
    expect(cameLater({ atFirst: share(0, 180), since: share(1, 1) })).toBe(false)
    expect(cameLater({ atFirst: share(0, 180), since: share(6, 900) })).toBe(false)
  })
})

import { expect, test } from 'bun:test'
import type { Retention, StoredPart, StoredTable, TelemetryImport } from '@vittas/contracts'
import { DAY_MS } from './month'
import { forecastStorage, maxSizeOf, partsToDelete, sizeOf } from './retention'

const GB = 1_000_000_000
const TODAY = Date.parse('2026-12-23')
const NOW = TODAY + DAY_MS / 2
const RETENTION: Retention = { detailDays: 30, numberDays: 90, maxBytes: null }

/** One day of a table, counted back from today */
const day = (table: StoredTable, ago: number, gigabytes = 1): StoredPart => ({
  table,
  from: TODAY - ago * DAY_MS,
  to: TODAY - (ago - 1) * DAY_MS,
  bytes: gigabytes * GB,
})
const PROJECT = 'c4a760a8-dbcf-4e14-9f39-645a8e933d74'
const store = (parts: StoredPart[], imports: TelemetryImport[] = []) => ({ parts, imports })
const importedAgo = (ago: number): TelemetryImport => ({
  projects: [PROJECT],
  importedAt: NOW - ago * DAY_MS,
})
const days = (table: StoredTable, from: number, to: number, gigabytes?: number) =>
  Array.from({ length: from - to + 1 }, (_, index) => day(table, from - index, gigabytes))
const agesOf = (parts: StoredPart[], table: StoredTable) =>
  parts.filter((part) => part.table === table).map(({ from }) => (TODAY - from) / DAY_MS)

test('a day is deleted once its last moment is too old, and numbers stay longer than requests', () => {
  const stored = [...days('requests', 32, 0), ...days('metric_points', 92, 0)]
  const { whole, others } = partsToDelete(store(stored), RETENTION, 1000 * GB, NOW)
  expect(agesOf(whole, 'requests')).toEqual([32, 31])
  expect(agesOf(whole, 'metric_points')).toEqual([92, 91])
  expect(others).toBeEmpty()
})

test('old days only lose the rows of other projects until the import itself is too old', () => {
  const stored = [...days('requests', 32, 0), ...days('metric_points', 92, 0)]
  const after = (ago: number) => partsToDelete(store(stored, [importedAgo(ago)]), RETENTION, 1000 * GB, NOW)

  const partsOf = ({ others }: ReturnType<typeof partsToDelete>) => others.map(({ part }) => part)

  const soon = after(29)
  expect(soon.whole).toBeEmpty()
  expect(agesOf(partsOf(soon), 'requests')).toEqual([32, 31])
  expect(agesOf(partsOf(soon), 'metric_points')).toEqual([92, 91])
  for (const { kept } of soon.others) expect(kept).toEqual([PROJECT])

  // Requests are kept for 30 days and metrics for 90
  const later = after(30)
  expect(agesOf(later.whole, 'requests')).toEqual([32, 31])
  expect(agesOf(partsOf(later), 'requests')).toBeEmpty()
  expect(agesOf(partsOf(later), 'metric_points')).toEqual([92, 91])
})

test('the size limit also takes days that were imported', () => {
  const stored = days('requests', 40, 0)
  const { whole, others } = partsToDelete(store(stored, [importedAgo(1)]), RETENTION, 39 * GB, NOW)
  expect(agesOf(whole, 'requests')).toEqual([40, 39])
  expect(others.map(({ part }) => part)).toEqual(days('requests', 38, 31))
})

test('above the size limit, the oldest day of every table goes until the rest fits', () => {
  const stored = [...days('spans', 4, 0, 2), ...days('logs', 4, 0), ...days('metric_points', 5, 0)]
  const { whole } = partsToDelete(store(stored), RETENTION, 12 * GB, NOW)
  expect(agesOf(whole, 'spans')).toEqual([4, 3])
  expect(agesOf(whole, 'logs')).toEqual([4, 3])
  expect(agesOf(whole, 'metric_points')).toEqual([5, 4, 3])
  expect(sizeOf(stored) - sizeOf(whole)).toBeLessThanOrEqual(12 * GB)
})

test('what fits exactly stays, and a day or week that is not over is never deleted', () => {
  const thisWeek: StoredPart = {
    table: 'request_stats_1m',
    from: TODAY - 2 * DAY_MS,
    to: TODAY + 5 * DAY_MS,
    bytes: GB,
  }
  const stored = [...days('spans', 1, 0), thisWeek]
  expect(partsToDelete(store(stored), RETENTION, 3 * GB, NOW).whole).toEqual([])
  expect(partsToDelete(store(stored), RETENTION, 0, NOW).whole).toEqual([day('spans', 1)])
})

test('without a size limit of its own, telemetry gets half of the disk', () => {
  const disk = { totalBytes: 40 * GB, freeBytes: 5 * GB }
  expect(maxSizeOf(RETENTION, disk)).toBe(20 * GB)
  expect(maxSizeOf({ ...RETENTION, maxBytes: 30 * GB }, disk)).toBe(30 * GB)
})

test('the forecast takes the last seven full days, without the first day and today', () => {
  const stored = [
    ...days('spans', 20, 8, 50),
    ...days('spans', 7, 1, 2),
    day('spans', 0, 9),
    ...days('metric_points', 20, 1, 0.1),
  ]
  expect(forecastStorage(store(stored), RETENTION, 1000 * GB, NOW)).toEqual({ bytes: 69 * GB, days: 30 })
  expect(forecastStorage(store([day('spans', 1), day('spans', 0)]), RETENTION, 1000 * GB, NOW)).toBeNull()
  expect(forecastStorage(store([]), RETENTION, 1000 * GB, NOW)).toBeNull()
})

test('the forecast starts after the first import, because apps were not sending before it, and goes on during later ones', () => {
  const stored = [...days('spans', 400, 390, 50), ...days('spans', 2, 0, 2)]
  const after = (...agos: number[]) =>
    forecastStorage(store(stored, agos.map(importedAgo)), RETENTION, 1000 * GB, NOW)
  expect(after(3)).toEqual({ bytes: 60 * GB, days: 30 })
  expect(after(3, 0)).toEqual({ bytes: 60 * GB, days: 30 })
  expect(after(0)).toBeNull()
})

test('the forecast says how many days fit when the size limit comes first', () => {
  const stored = days('spans', 10, 0, 2)
  expect(forecastStorage(store(stored), RETENTION, 25 * GB, NOW)).toEqual({ bytes: 25 * GB, days: 12 })
})

test('a week that is still running counts for the days it has', () => {
  const thisWeek: StoredPart = {
    table: 'request_stats_1m',
    from: TODAY - 2 * DAY_MS,
    to: TODAY + 5 * DAY_MS,
    bytes: 2.5 * GB,
  }
  const stored = [day('spans', 3, 1), day('spans', 2, 1), day('spans', 1, 1), day('spans', 0, 0.5), thisWeek]
  expect(forecastStorage(store(stored), RETENTION, 1000 * GB, NOW)).toEqual({ bytes: 120 * GB, days: 30 })
})

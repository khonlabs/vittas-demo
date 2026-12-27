import { expect, test } from 'bun:test'
import type { Retention, StoredPart, StoredTable, TelemetryImport } from '@vitthas/contracts'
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
const store = (parts: StoredPart[], imports: TelemetryImport[] = []) => ({ parts, imports })
const days = (table: StoredTable, from: number, to: number, gigabytes?: number) =>
  Array.from({ length: from - to + 1 }, (_, index) => day(table, from - index, gigabytes))
const agesOf = (parts: StoredPart[], table: StoredTable) =>
  parts.filter((part) => part.table === table).map(({ from }) => (TODAY - from) / DAY_MS)

test('a day is deleted once its last moment is too old, and numbers stay longer than requests', () => {
  const stored = [...days('requests', 32, 0), ...days('metric_points', 92, 0)]
  const deleted = partsToDelete(store(stored), RETENTION, 1000 * GB, NOW)
  expect(agesOf(deleted, 'requests')).toEqual([32, 31])
  expect(agesOf(deleted, 'metric_points')).toEqual([92, 91])
})

test('imported days stay until the import itself is too old, and what was sent before it and after the export does not', () => {
  const stored = days('requests', 400, 0)
  const at = (ago: number) => NOW - ago * DAY_MS
  const left = (imports: TelemetryImport[]) => {
    const deleted = partsToDelete(store(stored, imports), RETENTION, 1000 * GB, NOW)
    return agesOf(
      stored.filter((part) => !deleted.includes(part)),
      'requests',
    )
  }
  expect(left([{ until: at(300), importedAt: at(29) }])).toEqual([
    ...agesOf(days('requests', 400, 300), 'requests'),
    ...agesOf(days('requests', 30, 0), 'requests'),
  ])
  expect(left([{ until: at(300), importedAt: at(30) }])).toEqual(agesOf(days('requests', 30, 0), 'requests'))
})

test('above the size limit, the oldest day of every table goes until the rest fits', () => {
  const stored = [...days('spans', 4, 0, 2), ...days('logs', 4, 0), ...days('metric_points', 5, 0)]
  const deleted = partsToDelete(store(stored), RETENTION, 12 * GB, NOW)
  expect(agesOf(deleted, 'spans')).toEqual([4, 3])
  expect(agesOf(deleted, 'logs')).toEqual([4, 3])
  expect(agesOf(deleted, 'metric_points')).toEqual([5, 4, 3])
  expect(sizeOf(stored) - sizeOf(deleted)).toBeLessThanOrEqual(12 * GB)
})

test('what fits exactly stays, and a day or week that is not over is never deleted', () => {
  const thisWeek: StoredPart = {
    table: 'request_stats_1m',
    from: TODAY - 2 * DAY_MS,
    to: TODAY + 5 * DAY_MS,
    bytes: GB,
  }
  const stored = [...days('spans', 1, 0), thisWeek]
  expect(partsToDelete(store(stored), RETENTION, 3 * GB, NOW)).toEqual([])
  expect(partsToDelete(store(stored), RETENTION, 0, NOW)).toEqual([day('spans', 1)])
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

test('the forecast starts again after an import, because apps were not sending before it', () => {
  const stored = [...days('spans', 400, 390, 50), ...days('spans', 2, 0, 2)]
  const after = (ago: number) =>
    forecastStorage(
      store(stored, [{ until: NOW - 390 * DAY_MS, importedAt: NOW - ago * DAY_MS }]),
      RETENTION,
      1000 * GB,
      NOW,
    )
  expect(after(3)).toEqual({ bytes: 60 * GB, days: 30 })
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

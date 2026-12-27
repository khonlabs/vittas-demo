import type { Disk, Retention, Storage, StoredPart, StoredTable, TelemetryImport } from '@vitthas/contracts'
import { DAY_MS } from './month'

/** Which setting decides the age of a table */
export const KEPT_FOR: Record<StoredTable, 'detailDays' | 'numberDays'> = {
  spans: 'detailDays',
  requests: 'detailDays',
  logs: 'detailDays',
  exceptions: 'detailDays',
  metric_points: 'numberDays',
  request_stats_1m: 'numberDays',
}

type Stored = Pick<Storage, 'parts' | 'imports'>

/** Long enough to have a weekend in it, short enough to follow a change */
const PACE_DAYS = 7

export const sizeOf = (parts: StoredPart[]) => parts.reduce((sum, { bytes }) => sum + bytes, 0)

/** Half of the disk leaves room for the rest of the machine, and for ClickHouse, which writes a new copy whenever it merges data */
export const maxSizeOf = ({ maxBytes }: Retention, disk: Disk) => maxBytes ?? Math.floor(disk.totalBytes / 2)

/**
 * Everything up to this moment came from an import that is not older than `days`, so it stays however old it is.
 * What an app sent to this installation before that moment stays with it, because both are in the same partitions.
 */
export const importedUntil = (imports: TelemetryImport[], days: number, now: number) =>
  Math.max(
    0,
    ...imports.filter(({ importedAt }) => importedAt > now - days * DAY_MS).map(({ until }) => until),
  )

/**
 * What has to go: everything that is too old, then the oldest days of every table until the rest fits in `maxBytes`.
 * A day that is not over always stays, so the pages never go empty while apps are sending.
 */
export function partsToDelete(
  { parts, imports }: Stored,
  retention: Retention,
  maxBytes: number,
  now: number,
): StoredPart[] {
  const oldestFirst = parts.filter(({ to }) => to <= now).toSorted((a, b) => a.to - b.to)
  const isTooOld = ({ table, from, to }: StoredPart) => {
    const days = retention[KEPT_FOR[table]]
    return to <= now - days * DAY_MS && from > importedUntil(imports, days, now)
  }
  const deleted = oldestFirst.filter(isTooOld)
  const rest = oldestFirst.filter((part) => !isTooOld(part))
  let excess = sizeOf(parts) - sizeOf(deleted) - maxBytes
  while (excess > 0 && rest.length > 0) {
    // All tables lose the same day, so what is left always goes back equally far
    const day = rest.splice(0, rest.findLastIndex(({ to }) => to === rest[0]!.to) + 1)
    deleted.push(...day)
    excess -= sizeOf(day)
  }
  return deleted
}

/**
 * How much disk the settings lead to when the coming days are like the last full ones, and how many days of requests that holds.
 * Null before the first full day. The day the first data arrived is not a full one, and neither is the day of an import.
 */
export function forecastStorage(
  { parts, imports }: Stored,
  retention: Retention,
  maxBytes: number,
  now: number,
) {
  const today = now - (now % DAY_MS)
  const start = Math.max(
    today - PACE_DAYS * DAY_MS,
    Math.min(...parts.map(({ to }) => to)),
    ...imports.map(({ importedAt }) => importedAt - (importedAt % DAY_MS) + DAY_MS),
  )
  if (start >= today) return null
  const { detailDays, numberDays } = retention
  const perDay = { detailDays: 0, numberDays: 0 }
  for (const { table, from, to, bytes } of parts) {
    // A week that is not over has only been filled until now
    const end = Math.min(to, now)
    const counted = Math.max(0, Math.min(end, today) - Math.max(from, start))
    perDay[KEPT_FOR[table]] += (bytes * counted) / (end - from) / ((today - start) / DAY_MS)
  }
  return {
    bytes: Math.min(maxBytes, Math.round(perDay.detailDays * detailDays + perDay.numberDays * numberDays)),
    // The limit first takes the days that only have numbers, and then days that still have requests
    days: Math.min(detailDays, Math.floor(maxBytes / (perDay.detailDays + perDay.numberDays))),
  }
}

import type { Disk, Retention, Storage, StoredPart, StoredTable, TelemetryImport } from '@vittas/contracts'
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

/** The projects with an import that is not older than `days`. All they have stays however old it is, because its age counts from the import. */
export const importedProjects = (imports: TelemetryImport[], days: number, now: number) => [
  ...new Set(
    imports.filter(({ importedAt }) => importedAt > now - days * DAY_MS).flatMap(({ projects }) => projects),
  ),
]

type ToDelete = {
  /** Nobody keeps anything of these */
  whole: StoredPart[]
  /** These are too old as well, but the rows of the projects in `kept` stay */
  others: { part: StoredPart; kept: string[] }[]
}

/**
 * What has to go: everything that is too old, then the oldest days of every table until the rest fits in `maxBytes`.
 * A day that is not over always stays, so the pages never go empty while apps are sending.
 */
export function partsToDelete(
  { parts, imports }: Stored,
  retention: Retention,
  maxBytes: number,
  now: number,
): ToDelete {
  const keptIn = {
    detailDays: importedProjects(imports, retention.detailDays, now),
    numberDays: importedProjects(imports, retention.numberDays, now),
  }
  const oldestFirst = parts.filter(({ to }) => to <= now).toSorted((a, b) => a.to - b.to)
  const isTooOld = ({ table, to }: StoredPart) => to <= now - retention[KEPT_FOR[table]] * DAY_MS
  const isWhole = (part: StoredPart) => isTooOld(part) && keptIn[KEPT_FOR[part.table]].length === 0
  const whole = oldestFirst.filter(isWhole)
  const rest = oldestFirst.filter((part) => !isWhole(part))
  let excess = sizeOf(parts) - sizeOf(whole) - maxBytes
  while (excess > 0 && rest.length > 0) {
    // All tables lose the same day, so what is left always goes back equally far
    const day = rest.splice(0, rest.findLastIndex(({ to }) => to === rest[0]!.to) + 1)
    whole.push(...day)
    excess -= sizeOf(day)
  }
  return {
    whole,
    others: rest.filter(isTooOld).map((part) => ({ part, kept: keptIn[KEPT_FOR[part.table]] })),
  }
}

/**
 * How much disk the settings lead to when the coming days are like the last full ones, and how many days of requests that holds.
 * Null before the first full day. The day the first data arrived is not a full one. When that was an import, apps only began to send after it.
 */
export function forecastStorage(
  { parts, imports }: Stored,
  retention: Retention,
  maxBytes: number,
  now: number,
) {
  const today = now - (now % DAY_MS)
  const firstImport = Math.min(...imports.map(({ importedAt }) => importedAt))
  const start = Math.max(
    today - PACE_DAYS * DAY_MS,
    Math.min(...parts.map(({ to }) => to)),
    imports.length > 0 ? firstImport - (firstImport % DAY_MS) + DAY_MS : 0,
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

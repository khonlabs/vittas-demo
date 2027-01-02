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

type Stored = Pick<Storage, 'parts' | 'imports' | 'disk'>

/** Long enough to have a weekend in it, short enough to follow a change */
const PACE_DAYS = 7

/** Old days go to keep this much of the disk free, whoever fills it. Without any, both databases stop, and not even deleting works. */
export const RESERVED_BYTES = 3_000_000_000

/** Other programs never cost more than what is older than this. A copy of something in the wrong place would otherwise take the whole history. */
export const SAFE_DAYS = 3

export const sizeOf = (parts: StoredPart[]) => parts.reduce((sum, { bytes }) => sum + bytes, 0)

/** Half of the disk leaves room for the rest of the machine, and for ClickHouse, which writes a new copy whenever it merges data */
export const maxSizeOf = ({ maxBytes }: Retention, disk: Disk) => maxBytes ?? Math.floor(disk.totalBytes / 2)

/** What telemetry can have next to everything else that is on the disk now */
export const roomOf = ({ parts, disk }: Pick<Stored, 'parts' | 'disk'>) =>
  Math.max(0, sizeOf(parts) + disk.freeBytes + disk.leavingBytes - RESERVED_BYTES)

/** The projects with an import that is not older than `days`. All they have stays however old it is, because its age counts from the import. */
export const importedProjects = (imports: TelemetryImport[], days: number, now: number) => [
  ...new Set(
    imports.filter(({ importedAt }) => importedAt > now - days * DAY_MS).flatMap(({ projects }) => projects),
  ),
]

type ToDelete = {
  /** Nobody keeps anything of these */
  whole: StoredPart[]
  /** Those of `whole` that the settings would have kept, had the disk not been nearly full */
  early: StoredPart[]
  /** These are too old as well, but the rows of the projects in `kept` stay */
  others: { part: StoredPart; kept: string[] }[]
}

/**
 * What has to go: everything that is too old, then the oldest days of every table until the rest fits in the size limit and on the disk.
 * A day that is not over always stays, so the pages never go empty while apps are sending.
 */
export function partsToDelete(stored: Stored, retention: Retention, now: number): ToDelete {
  const { parts, imports, disk } = stored
  const keptIn = {
    detailDays: importedProjects(imports, retention.detailDays, now),
    numberDays: importedProjects(imports, retention.numberDays, now),
  }
  const oldestFirst = parts.filter(({ to }) => to <= now).toSorted((a, b) => a.to - b.to)
  const isTooOld = ({ table, to }: StoredPart) => to <= now - retention[KEPT_FOR[table]] * DAY_MS
  const isWhole = (part: StoredPart) => isTooOld(part) && keptIn[KEPT_FOR[part.table]].length === 0
  const tooOld = oldestFirst.filter(isWhole)
  const rest = oldestFirst.filter((part) => !isWhole(part))
  let left = sizeOf(parts) - sizeOf(tooOld)
  const takeOldest = (maxBytes: number, until: number) => {
    const taken: StoredPart[] = []
    while (left > maxBytes && rest[0] && rest[0].to <= until) {
      // All tables lose the same day, so what is left always goes back equally far
      const { to } = rest[0]
      const day = rest.splice(0, rest.findLastIndex((part) => part.to === to) + 1)
      taken.push(...day)
      left -= sizeOf(day)
    }
    return taken
  }
  const overLimit = takeOldest(maxSizeOf(retention, disk), now)
  const early = takeOldest(roomOf(stored), now - SAFE_DAYS * DAY_MS)
  return {
    whole: [...tooOld, ...overLimit, ...early],
    early,
    others: rest.filter(isTooOld).map((part) => ({ part, kept: keptIn[KEPT_FOR[part.table]] })),
  }
}

/**
 * How much disk the settings lead to when the coming days are like the last full ones, and how many days of requests that holds.
 * Null before the first full day. The day the first data arrived is not a full one. When that was an import, apps only began to send after it.
 */
export function forecastStorage({ parts, imports, disk }: Stored, retention: Retention, now: number) {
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
  const eachDay = perDay.detailDays + perDay.numberDays
  const maxBytes = Math.min(
    maxSizeOf(retention, disk),
    Math.max(roomOf({ parts, disk }), eachDay * SAFE_DAYS),
  )
  return {
    bytes: Math.round(Math.min(maxBytes, perDay.detailDays * detailDays + perDay.numberDays * numberDays)),
    // The limit first takes the days that only have numbers, and then days that still have requests
    days: Math.min(detailDays, Math.floor(maxBytes / eachDay)),
  }
}

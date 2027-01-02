import type { UptimeResult } from '@vittas/contracts'
import { type AlertPoint, readingOfDown } from './alert'

const MINUTE = 60_000

/** Results are kept this long. The uptime of a check covers the same period. */
export const UPTIME_DAYS = 7

/** An address as people say it, without the part that is the same everywhere */
export function uptimeName(url: string) {
  const { host, pathname, search } = new URL(url)
  return `${host}${pathname === '/' ? '' : pathname}${search}`
}

/** Such as "HTTP 503" or "No answer within 10 seconds" */
export const uptimeReason = ({ statusCode, error }: Pick<UptimeResult, 'statusCode' | 'error'>) =>
  statusCode === null ? (error ?? 'No answer') : `HTTP ${statusCode}`

/** Older than this, a result says nothing about now. It is a little longer than two of the longest intervals, so one late check doesn't matter. */
export const UPTIME_STALE_MS = 35 * MINUTE

/** Two checks in a row are missing, so the last one doesn't say how things are now. The worker stopped, or has no network. */
export const isOverdue = (checkedAt: number, intervalMinutes: number, now: number) =>
  now - checkedAt > (2 * intervalMinutes + 1) * MINUTE

type Check = Pick<UptimeResult, 'checkedAt' | 'up'>

/**
 * Whether an address is down by its latest check. One that failed doesn't say so until the next one fails too, because
 * an app that restarts is back by then. Null when the check before is missing or too old to tell.
 */
export function isDown(latest: Check, before: Check | undefined) {
  if (latest.up) return false
  if (!before || latest.checkedAt - before.checkedAt > UPTIME_STALE_MS) return null
  return !before.up
}

/**
 * For each minute, whether an address was down: 1, or 0 while it was up. Null when nobody knows.
 *
 * @param moments starts of minutes, in time order
 * @param results in time order
 */
export function downAt(moments: number[], results: Check[]): AlertPoint[] {
  let next = 0
  return moments.map((ts) => {
    const end = ts + MINUTE
    while (next < results.length && results[next]!.checkedAt < end) next++
    const latest = results[next - 1]
    const isRecent = latest && latest.checkedAt >= end - UPTIME_STALE_MS
    const down = isRecent ? isDown(latest, results[next - 2]) : null
    return { ts, reading: down === null ? null : readingOfDown(Number(down)) }
  })
}

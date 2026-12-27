import type { UptimeResult } from '@vitthas/contracts'
import type { AlertPoint } from './alert'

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

/**
 * For each minute, whether an address was down: 1, or 0 while it was up. Null when nobody checked it lately.
 *
 * @param moments starts of minutes, in time order
 * @param results in time order
 */
export function downAt(moments: number[], results: Pick<UptimeResult, 'checkedAt' | 'up'>[]): AlertPoint[] {
  let next = 0
  let latest: (typeof results)[number] | undefined
  return moments.map((ts) => {
    const end = ts + MINUTE
    while (next < results.length && results[next]!.checkedAt < end) latest = results[next++]
    const known = latest && latest.checkedAt >= end - UPTIME_STALE_MS
    return { ts, value: known ? (latest!.up ? 0 : 1) : null }
  })
}

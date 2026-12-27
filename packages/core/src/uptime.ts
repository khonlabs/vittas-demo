import type { UptimeResult } from '@vitthas/contracts'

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

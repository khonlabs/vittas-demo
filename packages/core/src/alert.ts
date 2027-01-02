import type {
  AlertCondition,
  AlertIncident,
  AlertMetric,
  AlertReading,
  Issue,
  IssueCondition,
  IssueKind,
  LevelCondition,
  TrafficCondition,
} from '@vittas/contracts'
import { chanceOf } from './compare'
import { count, int, minutes, ms } from './format'
import { ISSUE_KIND_LABELS, ISSUE_KINDS } from './issue-kind'

/** What a rule about a level sees in the window that ends with the minute `ts`. Null means there is nothing to measure. */
export type AlertPoint = { ts: number; reading: AlertReading | null }

/** The share of requests that may be slower than p95 */
const SLOWEST = 0.05

/**
 * How likely the requests in the window may be by accident, if the app was right at the limit. Every rule is evaluated
 * every minute, so even a small chance becomes a message that people learn to ignore. See `alert.simulation.test.ts`.
 */
export const MAX_CHANCE = 0.002

/** A value hovering around the limit has to stay normal this long to count as recovered. Otherwise the team gets so many messages that they stop reading. */
export const RECOVER_AFTER_MS = 5 * 60_000

type WindowStats = {
  requests: number
  /** Requests that failed, or that took longer than the limit */
  affected: number
  p95: number | null
}

/**
 * p95 above a limit is the same question as a failure rate: do more than 5% of the requests take longer?
 * So both ask if the share is above the limit for certain, and 2 slow requests of 30 alert nobody while 3 of 3 do.
 */
export function readingOf(
  condition: TrafficCondition,
  { requests, affected, p95 }: WindowStats,
): AlertReading | null {
  if (requests === 0) return null
  const share = affected / requests
  const allowed = condition.metric === 'p95' ? SLOWEST : condition.threshold / 100
  const isCertain = share > allowed && chanceOf(affected, requests, allowed) < MAX_CHANCE
  return {
    value: condition.metric === 'p95' ? p95! : share * 100,
    verdict: isCertain ? 'above' : share > allowed ? 'unsure' : 'below',
    counted: { requests, affected },
  }
}

/** Each address alerts on its own. An address is down only after two failed checks, so this needs no certainty of its own. */
export const readingOfDown = (down: number): AlertReading => ({
  value: down,
  verdict: down > 0 ? 'above' : 'below',
})

/**
 * When a rule about a level should alert. The preview page and the worker share this, so the count users see before creating a rule is what they will really get.
 * It starts when the value is above the limit for certain, and ends once it stays below. In between, and without data, nothing changes.
 *
 * @param points in time order
 * @param open an incident still open before the first point. It becomes the first in the result.
 */
export function incidentsOf(points: AlertPoint[], open?: AlertIncident): AlertIncident[] {
  const incidents = open ? [{ ...open }] : []
  let calmSince: number | null = null
  for (const { ts, reading } of points) {
    if (!reading) continue
    const last = incidents.at(-1)
    const active = last?.end === null ? last : null
    if (reading.verdict === 'below') {
      calmSince ??= ts
      if (active && ts - calmSince >= RECOVER_AFTER_MS) active.end = calmSince
      continue
    }
    calmSince = null
    if (reading.verdict === 'unsure') continue
    if (active) active.peak = Math.max(active.peak, reading.value)
    else incidents.push({ start: ts, end: null, peak: reading.value })
  }
  return incidents
}

/** Whether a rule tells about this issue when it is new. The preview page and the worker share this too. */
export const isAbout = (
  { kinds, environment, routeId }: IssueCondition,
  issue: Pick<Issue, 'kind' | 'environment' | 'routeId'>,
) =>
  kinds.includes(issue.kind) &&
  (environment === null || environment === issue.environment) &&
  (routeId === null || routeId === issue.routeId)

/** The same names as on the Requests page */
export const ALERT_METRIC_LABELS: Record<AlertMetric, string> = {
  newIssue: 'New issues',
  errorRate: 'Failure rate',
  p95: 'Response time',
  down: 'Uptime',
}

const FORMATS: Record<LevelCondition['metric'], (value: number) => string> = {
  p95: ms,
  errorRate: (value) => `${Number(value.toFixed(value < 10 ? 1 : 0))}%`,
  down: (value) => `${value} down`,
}
export const formatAlertValue = (metric: LevelCondition['metric'], value: number) => FORMATS[metric](value)

const describeKinds = (kinds: IssueKind[]) =>
  ISSUE_KINDS.every((kind) => kinds.includes(kind))
    ? 'Every new issue'
    : `New issues: ${ISSUE_KINDS.filter((kind) => kinds.includes(kind))
        .map((kind) => ISSUE_KIND_LABELS[kind])
        .join(', ')}`

/** Such as "Response time above 300 ms" */
export function describeLimit(condition: LevelCondition) {
  if (condition.metric === 'down') return 'An address is down'
  const { metric, threshold } = condition
  return `${ALERT_METRIC_LABELS[metric]} above ${formatAlertValue(metric, threshold)}`
}

/** Such as "Response time above 300 ms over 15 minutes" */
export function describeCondition(condition: AlertCondition) {
  switch (condition.metric) {
    case 'newIssue':
      return describeKinds(condition.kinds)
    case 'down':
      return describeLimit(condition)
    case 'errorRate':
    case 'p95':
      return `${describeLimit(condition)} over ${minutes(condition.windowMinutes)}`
  }
}

/** Such as "2 of 31 requests failed". The share alone doesn't say how much there is behind it. */
export const describeCounted = (
  { metric }: TrafficCondition,
  { requests, affected }: NonNullable<AlertReading['counted']>,
) => `${int(affected)} of ${count(requests, 'request')} ${metric === 'p95' ? 'took too long' : 'failed'}`

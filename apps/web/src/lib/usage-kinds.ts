import type { UsageKind } from '@vitthas/contracts'

/** How each kind of stored data looks, in the order it is stacked in charts. */
export const USAGE_KINDS: Record<UsageKind, { label: string; color: string }> = {
  span: { label: 'Spans', color: 'var(--u-span)' },
  request: { label: 'Requests', color: 'var(--u-request)' },
  job: { label: 'Jobs', color: 'var(--u-job)' },
  log: { label: 'Logs', color: 'var(--u-log)' },
  metric: { label: 'Metrics', color: 'var(--u-metric)' },
  error: { label: 'Errors', color: 'var(--critical)' },
}

import type { Measure } from '@vitthas/contracts'
import { bytes, int, ms, percent } from '~/lib/format'

/** What the chart can show, in the order of the columns of the table. */
export const MEASURES: Record<Measure, { label: string; format: (value: number) => string }> = {
  count: { label: 'Requests', format: int },
  errorRate: { label: 'Failure rate', format: percent },
  p50: { label: 'Response time, p50', format: ms },
  p95: { label: 'Response time, p95', format: ms },
  p99: { label: 'Response time, p99', format: ms },
  sentBytes: { label: 'Data sent', format: bytes },
}

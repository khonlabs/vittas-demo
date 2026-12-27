import type { BreakdownMeasure, Traffic, Transfer } from '@vitthas/contracts'
import { bytes, int, ms, percent } from '~/lib/format'

type MeasureLook = {
  /** On the button that shows it over time. */
  label: string
  format: (value: number) => string
  /** Its bar in a list, in the color that it has on the chart. */
  color: string
}

/** What is known about requests over time, in the order in which every page shows it. */
export const MEASURES: Record<BreakdownMeasure, MeasureLook> = {
  count: { label: 'Requests', format: int, color: 'var(--bar)' },
  errorRate: { label: 'Failure rate', format: percent, color: 'var(--critical)' },
  p95: { label: 'Response time', format: ms, color: 'var(--foreground)' },
  sentBytes: { label: 'Data transfer', format: bytes, color: 'var(--line-4)' },
}

export const MEASURE_ORDER = Object.keys(MEASURES) as BreakdownMeasure[]

export const totalTransfer = ({ buckets }: Pick<Traffic, 'buckets'>) =>
  buckets.reduce<Transfer>(
    (total, { transfer }) => ({
      received: total.received + transfer.received,
      sent: total.sent + transfer.sent,
      measured: total.measured + transfer.measured,
    }),
    { received: 0, sent: 0, measured: 0 },
  )

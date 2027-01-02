import type { Traffic } from '@vittas/contracts'
import { ChartFrame } from '~/components/charts/chart-frame'
import { CountChart, type Part } from '~/components/charts/count-chart'
import { Key } from '~/components/charts/key'
import { TextLink } from '~/components/page'
import { EmptyState } from '~/components/states'
import { TrafficIcon } from '~/icons'
import { bytes, percent } from '~/lib/format'
import { totalTransfer } from '~/lib/measures'
import type { RequestChartProps } from './props'

type Bucket = Traffic['buckets'][number] & { count: number }

const DIRECTIONS: Part<Bucket>[] = [
  { label: 'Sent', color: 'var(--transfer)', of: ({ transfer }) => transfer.sent },
  { label: 'Received', color: 'var(--transfer-in)', of: ({ transfer }) => transfer.received },
]

type TransferChartProps = Pick<RequestChartProps, 'height' | 'selected' | 'onSelect'> & { traffic: Traffic }

/** How much data went in and out. */
export function TransferChart({ traffic, ...chart }: TransferChartProps) {
  const { buckets, bucketMs, completeUntil, stats } = traffic
  const { measured } = totalTransfer(traffic)
  if (measured === 0 && stats.count > 0)
    return (
      <EmptyState
        picture={TrafficIcon}
        title="Your app doesn't say how big its answers are"
        action={<TextLink to="/settings/connect">See how to connect</TextLink>}
      >
        Our SDK does from version 0.6.0.
      </EmptyState>
    )
  const known = stats.count > 0 ? measured / stats.count : 1
  return (
    <ChartFrame
      title="Data transfer"
      note={
        <>
          {known < 0.99 && <span>Known for {percent(known)} of requests. Streams don't say their size.</span>}
          {DIRECTIONS.map(({ label, color }) => (
            <Key key={label} color={color}>
              {label}
            </Key>
          ))}
        </>
      }
    >
      <CountChart
        buckets={buckets.map((bucket) => ({
          ...bucket,
          count: bucket.transfer.sent + bucket.transfer.received,
        }))}
        bucketMs={bucketMs}
        completeUntil={completeUntil}
        label="Data transfer over time"
        format={bytes}
        parts={DIRECTIONS}
        {...chart}
      />
    </ChartFrame>
  )
}

import type { Traffic } from '@vittas/contracts'
import { ChartFrame } from '~/components/charts/chart-frame'
import { CountChart, type Part } from '~/components/charts/count-chart'
import { Key } from '~/components/charts/key'
import type { RequestChartProps } from './props'

type Bucket = Traffic['buckets'][number] & { count: number }

const PARTS: Part<Bucket>[] = [
  { label: '5xx', color: 'var(--critical)', of: ({ answers }) => answers.serverError },
  { label: '4xx', color: 'var(--warn)', of: ({ answers }) => answers.clientError },
  { label: '3xx', color: 'var(--bar)', of: ({ answers }) => answers.redirect },
  { label: '2xx', color: 'var(--ok)', of: ({ answers }) => answers.success },
]

type AnswersChartProps = Pick<RequestChartProps, 'height' | 'selected' | 'onSelect'> & { traffic: Traffic }

/** What the answers were, for people who know the status codes. */
export const AnswersChart = ({
  traffic: { buckets, bucketMs, completeUntil },
  ...chart
}: AnswersChartProps) => (
  <ChartFrame
    title="Answers by status"
    note={PARTS.map(({ label, color }) => (
      <Key key={label} color={color}>
        {label}
      </Key>
    ))}
  >
    <CountChart
      buckets={buckets.map((bucket) => ({
        ...bucket,
        count: Object.values(bucket.answers).reduce((a, b) => a + b, 0),
      }))}
      bucketMs={bucketMs}
      completeUntil={completeUntil}
      label="Answers over time, by status"
      noun="answer"
      parts={PARTS}
      {...chart}
    />
  </ChartFrame>
)

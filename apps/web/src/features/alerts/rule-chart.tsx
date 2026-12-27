import type { AlertCondition, AlertPreview } from '@vitthas/contracts'
import { formatAlertValue } from '@vitthas/core/alert'
import { CountChart } from '~/components/charts/count-chart'
import { ThresholdChart } from '~/components/charts/threshold-chart'
import { MIN } from '~/lib/duration'

type RuleChartProps = { rule: AlertCondition; series: AlertPreview['series']; height?: number }

/** The last 24 hours against the limit. What is counted uses bars. */
export function RuleChart({
  rule: { metric, threshold, windowMinutes },
  series,
  height = 116,
}: RuleChartProps) {
  if (metric === 'newError')
    return (
      <CountChart
        buckets={series.map(({ ts, value }) => ({ ts, count: value ?? 0 }))}
        bucketMs={windowMinutes * MIN}
        label="New errors in the last 24 hours"
        height={height}
      />
    )
  if (metric === 'down')
    return (
      <CountChart
        buckets={series.map(({ ts, value }) => ({ ts, count: value ?? 0 }))}
        bucketMs={series[1]!.ts - series[0]!.ts}
        label="Addresses that were down in the last 24 hours"
        format={(value) => formatAlertValue(metric, value)}
        axisTo={2}
        height={height}
      />
    )
  return (
    <ThresholdChart
      series={series}
      threshold={threshold}
      format={(value) => formatAlertValue(metric, value)}
      height={height}
    />
  )
}

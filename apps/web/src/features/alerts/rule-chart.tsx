import type { AlertCondition, AlertPast } from '@vittas/contracts'
import { formatAlertValue } from '@vittas/core/alert'
import { failsRequests } from '@vittas/core/impact'
import { CountChart } from '~/components/charts/count-chart'
import { ThresholdChart } from '~/components/charts/threshold-chart'

const HEIGHT = 116

type RuleChartProps = { condition: AlertCondition; series: AlertPast['series'] }

/** What is counted uses bars */
const Counted = ({ series, ...props }: Pick<RuleChartProps, 'series'> & CountedProps) => (
  <CountChart
    {...props}
    buckets={series.map(({ ts, value }) => ({ ts, count: value ?? 0 }))}
    bucketMs={series[1]!.ts - series[0]!.ts}
    height={HEIGHT}
  />
)
type CountedProps = {
  label: string
  noun?: string
  color?: string
  format?: (value: number) => string
  axisTo?: number
}

/** The last 24 hours: every new issue, or a level against its limit */
export function RuleChart({ condition, series }: RuleChartProps) {
  switch (condition.metric) {
    case 'newIssue':
      return (
        <Counted
          series={series}
          label="New issues in the last 24 hours"
          noun="new issue"
          color={
            condition.kinds.some((kind) => failsRequests({ kind, impact: null }))
              ? 'var(--critical)'
              : 'var(--warn)'
          }
        />
      )
    case 'down':
      return (
        <Counted
          series={series}
          label="Addresses that were down in the last 24 hours"
          format={(value) => formatAlertValue('down', value)}
          axisTo={2}
        />
      )
    case 'errorRate':
    case 'p95':
      return (
        <ThresholdChart
          series={series}
          threshold={condition.threshold}
          format={(value) => formatAlertValue(condition.metric, value)}
          height={HEIGHT}
        />
      )
  }
}

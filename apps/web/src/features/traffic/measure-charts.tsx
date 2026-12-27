import type { BreakdownMeasure, Traffic } from '@vitthas/contracts'
import { useAdvanced } from '~/lib/view'
import { AnswersChart } from './charts/answers-chart'
import { FailureRateChart } from './charts/failure-rate-chart'
import type { RequestChartProps } from './charts/props'
import { RequestChart } from './charts/request-chart'
import { RequestCountChart } from './charts/request-count-chart'
import { ResponseTimeChart } from './charts/response-time-chart'
import { TimeSpentChart } from './charts/time-spent-chart'
import { TransferChart } from './charts/transfer-chart'

export const CHART_HEIGHT = 280

type MeasureChartsProps = Omit<RequestChartProps, 'height'> & {
  measure: BreakdownMeasure
  traffic: Traffic
}

/** One number over time, with what helps to read it. Advanced adds what experts look at next. */
export function MeasureCharts({ measure, traffic, ...rest }: MeasureChartsProps) {
  const advanced = useAdvanced()
  const chart = { ...rest, height: CHART_HEIGHT }
  const { height, selected, onSelect } = chart
  if (measure === 'errorRate') return <FailureRateChart {...chart} />
  if (measure === 'sentBytes') return <TransferChart {...{ traffic, height, selected, onSelect }} />
  if (measure === 'count')
    return advanced ? (
      <div className="grid gap-x-10 gap-y-8 xl:grid-cols-2">
        <RequestCountChart {...chart} />
        <AnswersChart {...{ traffic, height, selected, onSelect }} />
      </div>
    ) : (
      <RequestCountChart {...chart} />
    )
  return (
    <div className="grid gap-x-10 gap-y-8 xl:grid-cols-2">
      {advanced && (
        <div className="xl:col-span-2">
          <RequestChart {...chart} />
        </div>
      )}
      <ResponseTimeChart {...chart} />
      <TimeSpentChart {...chart} />
    </div>
  )
}

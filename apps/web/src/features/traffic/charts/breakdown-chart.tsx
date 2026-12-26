import type { Breakdown } from '@vitthas/contracts'
import { ChartFrame } from '~/components/charts/chart-frame'
import { LineChart } from '~/components/charts/line-chart'
import { DIMENSIONS } from '~/lib/dimensions'
import { MEASURES } from '~/lib/measures'
import { lineColors } from '~/lib/metrics'
import { useGroupName } from '../group-name'
import type { RequestChartProps } from './props'

type BreakdownChartProps = Pick<RequestChartProps, 'height' | 'selected' | 'onSelect'> & {
  breakdown: Breakdown
}

/** The same number for each part, such as each version. The list below names the lines. */
export function BreakdownChart({ breakdown, ...chart }: BreakdownChartProps) {
  const { measure, by, groups, lines, from, bucketMs, deploys } = breakdown
  const nameOf = useGroupName()
  const { label, format } = MEASURES[measure]
  const colorOf = lineColors(lines.map(({ name }) => name))
  return (
    <ChartFrame
      title={`${label} by ${DIMENSIONS[by].toLowerCase()}`}
      note={groups.length > lines.length && `The ${lines.length} highest. The list below has the rest.`}
    >
      <LineChart
        lines={lines.map(({ name, values }) => ({
          name: nameOf(by, name).text,
          color: colorOf(name),
          values,
        }))}
        from={from}
        bucketMs={bucketMs}
        deploys={deploys}
        format={format}
        label={`${label} over time, by ${DIMENSIONS[by].toLowerCase()}`}
        {...chart}
      />
    </ChartFrame>
  )
}

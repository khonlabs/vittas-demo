import type { Usage } from '@vitthas/contracts'
import { dayName } from '@vitthas/core/month'
import { BarChart } from '~/components/charts/bar-chart'
import { Panel } from '~/components/page'
import { bytes, count } from '~/lib/format'
import { USAGE_KINDS } from '~/lib/usage-kinds'
import { KindSwatch } from './kinds'
import { KINDS, totalOf } from './totals'

export function DaysChart({ days }: Pick<Usage, 'days'>) {
  return (
    <Panel className="overflow-visible p-4">
      <BarChart
        label="Size stored each day, by kind"
        format={bytes}
        bars={days.map(({ day, kinds }) => ({
          key: day,
          label: dayName(day),
          parts: KINDS.map((kind) => ({ color: USAGE_KINDS[kind].color, value: kinds[kind].bytes })),
          tip: <DayTip day={day} kinds={kinds} />,
        }))}
      />
    </Panel>
  )
}

/** The kinds in the order of the bar, so the top one comes first. */
function DayTip({ day, kinds }: Usage['days'][number]) {
  const total = totalOf(kinds)
  if (total.records === 0) return <p className="text-muted-foreground">{dayName(day)}, nothing stored</p>
  return (
    <>
      <p className="mb-1 text-muted-foreground">
        {dayName(day)}, <span className="font-medium text-foreground">{bytes(total.bytes)}</span>
      </p>
      {KINDS.toReversed().map((kind) => (
        <p key={kind} className="flex items-center gap-2">
          <KindSwatch kind={kind} />
          <span className="mr-auto pr-4">{USAGE_KINDS[kind].label}</span>
          <span className="text-muted-foreground">{count(kinds[kind].records, 'record')}</span>
          <span className="w-16 text-right font-medium">{bytes(kinds[kind].bytes)}</span>
        </p>
      ))}
    </>
  )
}

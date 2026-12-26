import type { Usage } from '@vitthas/contracts'
import { monthName } from '@vitthas/core/month'
import { BarChart } from '~/components/charts/bar-chart'
import { Panel } from '~/components/page'
import { bytes, count } from '~/lib/format'

const MONTHS_SHOWN = 12
/** Below this share of the limit, its line would press every bar flat */
const LIMIT_IN_REACH = 0.25

/** The last year, with the limit when it is close enough to matter. */
export function MonthsChart({ usage: { months, estimatedBytes, limitBytes } }: { usage: Usage }) {
  const shown = months.slice(-MONTHS_SHOWN)
  const current = months.at(-1)!.month
  const highest = Math.max(estimatedBytes ?? 0, ...shown.map((month) => month.bytes))
  return (
    <Panel className="overflow-visible p-4">
      <BarChart
        label={`Size stored each month: ${shown.map((each) => `${monthName(each.month)} ${bytes(each.bytes)}`).join(', ')}`}
        format={bytes}
        line={
          limitBytes !== null && highest >= limitBytes * LIMIT_IN_REACH
            ? { value: limitBytes, label: `Limit ${bytes(limitBytes)}` }
            : undefined
        }
        bars={shown.map(({ month, records, bytes: size }) => {
          const expected = month === current ? estimatedBytes : null
          return {
            key: month,
            label: monthName(month).slice(0, 3),
            parts: [
              { color: 'var(--primary)', value: size },
              { color: 'var(--axis)', value: Math.max(0, (expected ?? 0) - size) },
            ],
            tip: (
              <>
                <p className="text-muted-foreground">{monthName(month)}</p>
                <p>
                  <span className="font-medium">{bytes(size)}</span> in {count(records, 'record')}
                </p>
                {expected !== null && <p>About {bytes(expected)} by the end</p>}
              </>
            ),
          }
        })}
      />
    </Panel>
  )
}

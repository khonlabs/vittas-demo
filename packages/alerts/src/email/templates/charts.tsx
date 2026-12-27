import type { AlertTraffic } from '@vittas/contracts'
import { Column, Row } from 'react-email'
import { BORDER, NOTE } from './theme'

const HEIGHT = 88
/** A value is still visible when it is close to zero */
const MIN_BAR = 2

type BarProps = { height: number; className: string }

const Bar = ({ height, className }: BarProps) => (
  <div className={`text-[0px] leading-[0px] ${className}`} style={{ height }} />
)

const Ends = ({ from, to }: { from: string; to: string }) => (
  <Row className="table-fixed">
    <Column className={`pt-1.5 text-left text-xs ${NOTE}`}>{from}</Column>
    <Column className={`pt-1.5 text-right text-xs ${NOTE}`}>{to}</Column>
  </Row>
)

type ValueChartProps = {
  series: AlertTraffic['series']
  limit: number
  limitLabel: string
  from: string
  to: string
}

/**
 * Values over time against the limit. The upper row has the part of each bar above the limit in red, the lower row the rest,
 * and the line between the rows is the limit.
 */
export function ValueChart({ series, limit, limitLabel, from, to }: ValueChartProps) {
  const highest = Math.max(limit * 1.2, ...series.map(({ value }) => value ?? 0))
  const pixels = (value: number) => Math.round((value / highest) * HEIGHT)
  const above = HEIGHT - pixels(limit)
  return (
    <>
      <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} className="table-fixed">
        <tbody>
          <tr>
            {series.map(({ ts, value }) => (
              <td key={ts} className="pr-px align-bottom" height={above}>
                {value !== null && value > limit && (
                  <Bar
                    height={Math.max(MIN_BAR, pixels(value - limit))}
                    className="bg-critical dark:bg-dark-critical"
                  />
                )}
              </td>
            ))}
          </tr>
          <tr>
            <td
              colSpan={series.length}
              className="h-px border-0 border-t border-dashed border-note text-[0px] leading-[0px] dark:border-dark-note"
            >
              &nbsp;
            </td>
          </tr>
          <tr>
            {series.map(({ ts, value }) => (
              <td key={ts} className="pr-px align-bottom" height={HEIGHT - above}>
                {value === null ? (
                  <Bar height={1} className="bg-axis dark:bg-dark-axis" />
                ) : (
                  <Bar
                    height={Math.max(MIN_BAR, pixels(Math.min(value, limit)))}
                    className="bg-ok dark:bg-dark-ok"
                  />
                )}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      <Row className={`table-fixed border-0 border-t ${BORDER}`}>
        <Column className={`pt-1.5 text-left text-xs ${NOTE}`}>{from}</Column>
        <Column className={`pt-1.5 text-center text-xs ${NOTE}`}>{limitLabel}</Column>
        <Column className={`pt-1.5 text-right text-xs ${NOTE}`}>{to}</Column>
      </Row>
    </>
  )
}

type CheckStripProps = { checks: { ts: number; up: boolean }[]; from: string; to: string }

/** A bar for every check. The failed ones are red and also taller, so nobody has to tell them apart by color. */
export const CheckStrip = ({ checks, from, to }: CheckStripProps) => (
  <>
    <Row className="table-fixed">
      {checks.map(({ ts, up }) => (
        <Column key={ts} className="pr-px align-bottom" height={28}>
          <Bar
            height={up ? 14 : 28}
            className={up ? 'bg-good dark:bg-dark-good' : 'bg-critical dark:bg-dark-critical'}
          />
        </Column>
      ))}
    </Row>
    <Ends from={from} to={to} />
  </>
)

type LimitBarProps = {
  /** Shares of the limit, from 0 to 1 */
  used: number
  estimated: number
}

/** How full the month is. The paler part is what the days that are left will probably add. */
export function LimitBar({ used, estimated }: LimitBarProps) {
  const full = Math.min(1, used) * 100
  const more = Math.max(0, Math.min(1, estimated) * 100 - full)
  const parts = [
    { width: full, className: 'bg-primary dark:bg-dark-primary' },
    { width: more, className: 'bg-axis dark:bg-dark-axis' },
    { width: 100 - full - more, className: 'bg-muted dark:bg-dark-muted' },
  ]
  return (
    <Row className="mt-6 table-fixed">
      {parts.map(
        ({ width, className }) =>
          width > 0 && (
            <Column
              key={className}
              width={`${width}%`}
              className={`h-2.5 text-[0px] leading-[10px] ${className}`}
            >
              &nbsp;
            </Column>
          ),
      )}
    </Row>
  )
}

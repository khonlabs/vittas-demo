import { Toolbar } from '@base-ui/react/toolbar'
import { barTime } from '~/lib/format'

export type Period = { from: number; to: number }

type PickTimeProps = {
  /** What the chart shows. */
  label: string
  /** When each part of the chart starts, with what it shows as text. */
  parts: { ts: number; text: string }[]
  bucketMs: number
  completeUntil: number
  x: (ts: number) => number
  top: number
  height: number
  onHover: (index: number | null) => void
  onSelect: (period: Period) => void
}

/** Lets people pick a part of a chart over time. One stop for the keyboard, then the arrow keys move from part to part. */
export const PickTime = ({
  label,
  parts,
  bucketMs,
  completeUntil,
  x,
  top,
  height,
  onHover,
  onSelect,
}: PickTimeProps) => (
  <Toolbar.Root aria-label={`Pick a time in ${label.toLowerCase()}`} onBlur={() => onHover(null)}>
    {parts.map(({ ts, text }, index) => (
      <Toolbar.Button
        key={ts}
        aria-label={`${barTime(ts, ts + bucketMs, completeUntil)}, ${text}`}
        className="absolute cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring"
        style={{ left: x(ts), width: x(ts + bucketMs) - x(ts), top, height }}
        onFocus={() => onHover(index)}
        onClick={() => onSelect({ from: ts, to: ts + bucketMs })}
      />
    ))}
  </Toolbar.Root>
)

type SelectedPeriodProps = Pick<PickTimeProps, 'x' | 'top' | 'height'> & { period: Period }

/** The part that was picked, behind the marks of the chart. */
export const SelectedPeriod = ({ period: { from, to }, x, top, height }: SelectedPeriodProps) => (
  <rect x={x(from)} y={top} width={x(to) - x(from)} height={height} fill="var(--accent)" />
)

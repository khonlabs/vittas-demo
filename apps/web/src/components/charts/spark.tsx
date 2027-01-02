import { cn } from 'cn'
import { areaPath, linear, linePath, type Point } from '~/lib/scale'

/** Zero is always in it, so a small change never looks like a big one. All zeros make a flat line at the bottom. */
function heights(values: (number | null)[], bottom: number, top: number) {
  const shown = values.map((v) => v ?? 0)
  const lowest = Math.min(0, ...shown)
  const highest = Math.max(0, ...shown)
  // Not at least 1, because a share is always less
  return linear([lowest, highest > lowest ? highest : 1], bottom, top)
}

type SparkLineProps = {
  values: (number | null)[]
  label: string
  color: string
  width?: number
  height?: number
}

/** A small trend line for tables. */
export function SparkLine({ values, label, color, width = 96, height = 28 }: SparkLineProps) {
  const y = heights(values, height - 4, 4)
  const points = values.map((v, i): Point | null =>
    v === null ? null : [3 + (i * (width - 8)) / Math.max(1, values.length - 1), y.at(v)],
  )
  const last = points.findLast((p) => p !== null)
  return (
    <svg width={width} height={height} role="img" aria-label={label} className="overflow-visible">
      <path d={linePath(points)} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="bevel" />
      {last && <rect x={last[0] - 2.5} y={last[1] - 2.5} width={5} height={5} fill={color} />}
    </svg>
  )
}

type SparkAreaProps = { values: (number | null)[]; label: string; color: string; className?: string }

/** The shape of a number over time, as wide as its place. For next to the number itself, which says how much. */
export function SparkArea({ values, label, color, className }: SparkAreaProps) {
  const y = heights(values, 39, 2)
  const points = values.map((v, i): Point | null =>
    v === null ? null : [(i / Math.max(1, values.length - 1)) * 100, y.at(v)],
  )
  // Such as the first value of a new app. A line needs two.
  const alone = points.map((point, i) => (points[i - 1] || points[i + 1] ? null : point))
  // Stretched to its place, but lines stay as thin and dots as square as they are
  const stroke = { fill: 'none', stroke: color, vectorEffect: 'non-scaling-stroke' } as const
  return (
    <svg
      viewBox="0 0 100 40"
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      className={cn('block h-10 w-full', className)}
    >
      {/* The line of a zero is drawn just inside, and the fill goes on to the edge */}
      <path d={areaPath(points, y.at(0) + 1)} fill={color} opacity={0.12} />
      <path d={linePath(points)} {...stroke} strokeWidth={1.25} strokeLinejoin="bevel" />
      <path d={linePath(alone)} {...stroke} strokeWidth={5} strokeLinecap="square" />
    </svg>
  )
}

/** How often an error happened, for lists. Empty slots still show as a thin line. */
export function SparkBars({ values, label, color }: { values: number[]; label: string; color: string }) {
  const max = Math.max(...values, 1)
  return (
    <div role="img" aria-label={label} className="flex h-7 w-32 items-end gap-0.5">
      {values.map((v, i) => (
        <span
          key={i}
          className="flex-1"
          style={{
            height: v ? `${Math.max(14, (v / max) * 100)}%` : 1,
            background: v ? color : 'var(--axis)',
          }}
        />
      ))}
    </div>
  )
}

import { cn } from 'cn'
import { areaPath, linePath, type Point } from '~/lib/scale'

type SparkLineProps = {
  values: (number | null)[]
  label: string
  color: string
  width?: number
  height?: number
}

/** A small trend line for tables. */
export function SparkLine({ values, label, color, width = 96, height = 28 }: SparkLineProps) {
  const shown = values.map((v) => v ?? 0)
  const lowest = Math.min(0, ...shown)
  // Not at least 1, because a share is always less. All zeros make a flat line at the bottom.
  const spread = Math.max(0, ...shown) - lowest || 1
  const points = values.map((v, i): [number, number] | null =>
    v === null
      ? null
      : [3 + (i * (width - 8)) / (values.length - 1), height - 4 - ((v - lowest) / spread) * (height - 8)],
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
  const max = Math.max(0, ...values.map((v) => v ?? 0)) || 1
  const points = values.map((v, i): Point | null =>
    v === null ? null : [(i / Math.max(1, values.length - 1)) * 100, 39 - (v / max) * 37],
  )
  return (
    <svg
      viewBox="0 0 100 40"
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      className={cn('block h-10 w-full', className)}
    >
      <path d={areaPath(points, 40)} fill={color} opacity={0.12} />
      <path
        d={linePath(points)}
        fill="none"
        stroke={color}
        strokeWidth={1.25}
        strokeLinejoin="bevel"
        // Stretched to its place, but the line stays as thin as it is
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

/** How often an error happened, for lists. Empty slots still show as a thin line. */
export function SparkBars({ values, label }: { values: number[]; label: string }) {
  const max = Math.max(...values, 1)
  return (
    <div role="img" aria-label={label} className="flex h-7 w-32 items-end gap-0.5">
      {values.map((v, i) => (
        <span
          key={i}
          className="flex-1"
          style={{
            height: v ? `${Math.max(14, (v / max) * 100)}%` : 1,
            background: v ? 'var(--critical)' : 'var(--axis)',
          }}
        />
      ))}
    </div>
  )
}

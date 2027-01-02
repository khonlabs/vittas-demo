import type { Deploy } from '@vittas/contracts'
import { completeBars } from '@vittas/core/time-range'
import { useState } from 'react'
import { useWidth } from '~/hooks/use-width'
import { barTime, count, int } from '~/lib/format'
import { INCOMPLETE_OPACITY, linear, niceMax } from '~/lib/scale'
import { PLOT_LEFT, plotTop, TimeAxis, TIMES_HEIGHT, ValueAxis } from './axes'
import { DeployMarkers } from './deploy-markers'
import { Key } from './key'
import { type Period, PickTime, SelectedPeriod } from './pick-time'
import { Tip } from './tip'

type Bucket = { ts: number; count: number }

/** A share of every bar that has its own color. */
export type Part<B extends Bucket> = { label: string; color: string; of: (bucket: B) => number }

type CountChartProps<B extends Bucket> = {
  buckets: B[]
  bucketMs: number
  /** Bars that end after this are lighter, because not everything in them has arrived. */
  completeUntil?: number
  deploys?: Deploy[]
  label: string
  height?: number
  /** What is counted. */
  noun?: string
  /** For amounts that aren't a number of things, such as time. */
  format?: (amount: number) => string
  /** What an empty bar means, when that is not the same as none of them. */
  nothing?: string
  /** The axis goes up to at least this. Half a request doesn't exist, so an axis of counts has room for two. */
  axisTo?: number
  /** Of bars without parts */
  color?: string
  /** From the top of the bar down. Together they are the whole count. */
  parts?: Part<B>[]
  selected?: Period
  onSelect?: (period: Period) => void
}

/** How many times something happened over time, or an amount that adds up from its parts. */
export function CountChart<B extends Bucket>({
  buckets,
  bucketMs,
  completeUntil = Number.POSITIVE_INFINITY,
  deploys = [],
  label,
  height = 200,
  noun = 'time',
  format,
  nothing,
  axisTo = format ? 0 : 2,
  color = 'var(--critical)',
  parts: given,
  selected,
  onSelect,
}: CountChartProps<B>) {
  const parts: Part<B>[] = given ?? [{ label: '', color, of: ({ count }) => count }]
  const [ref, width] = useWidth<HTMLDivElement>(800)
  const [hover, setHover] = useState<number | null>(null)
  const from = buckets[0].ts
  const to = from + bucketMs * buckets.length
  const complete = completeBars({ from, bucketMs, buckets: buckets.length, completeUntil })
  const max = Math.max(axisTo, niceMax(Math.max(...buckets.map((b) => b.count))))
  const amount = (n: number) => {
    if (n === 0 && nothing) return nothing
    return format ? format(n) : count(n, noun)
  }
  const top = plotTop(deploys)
  const bottom = height - TIMES_HEIGHT
  const x = linear([from, to], PLOT_LEFT, width)
  const y = linear([0, max], bottom, top)
  // The data can change under the pointer, so the hovered bar may no longer exist
  const hovered = hover === null ? undefined : buckets[hover]
  const total = buckets.reduce((s, b) => s + b.count, 0)
  return (
    <div
      ref={ref}
      className="relative overflow-x-clip"
      style={{ height }}
      onPointerMove={(e) => {
        const i = Math.floor(
          (x.invert(e.clientX - e.currentTarget.getBoundingClientRect().left) - from) / bucketMs,
        )
        setHover(buckets[i] ? i : null)
      }}
      onPointerLeave={() => setHover(null)}
    >
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={format ? label : `${label}: ${int(total)} in total`}
        className="absolute inset-0 text-xs tabular-nums"
      >
        <ValueAxis
          values={[0, max / 2, max].filter((value) => format || Number.isInteger(value))}
          y={y.at}
          width={width}
          format={format ?? int}
        />
        <TimeAxis domain={[from, to]} x={x.at} width={width} height={height} />
        {selected && <SelectedPeriod period={selected} x={x.at} top={top} height={bottom - top} />}
        {hovered && (
          <rect
            x={x.at(hovered.ts)}
            y={top}
            width={x.at(from + bucketMs) - x.at(from)}
            height={bottom - top}
            fill="var(--muted)"
          />
        )}
        {buckets.map((bucket, index) => {
          let below = bucket.count
          return parts.map(({ label, color, of }) => {
            const size = of(bucket)
            const upTo = below
            below -= size
            return (
              size > 0 && (
                <rect
                  key={`${bucket.ts} ${label}`}
                  x={x.at(bucket.ts) + 1}
                  y={y.at(upTo)}
                  width={Math.max(1, x.at(bucket.ts + bucketMs) - x.at(bucket.ts) - 2)}
                  height={y.at(below) - y.at(upTo)}
                  fill={color}
                  opacity={index < complete ? 1 : INCOMPLETE_OPACITY}
                />
              )
            )
          })
        })}
      </svg>
      {onSelect && (
        <PickTime
          label={label}
          parts={buckets.map((bucket) => ({ ts: bucket.ts, text: amount(bucket.count) }))}
          bucketMs={bucketMs}
          completeUntil={completeUntil}
          x={x.at}
          top={top}
          height={bottom - top}
          onHover={setHover}
          onSelect={onSelect}
        />
      )}
      <DeployMarkers deploys={deploys} x={x.at} width={width} height={bottom} />
      {hovered && (
        <Tip x={x.at(hovered.ts + bucketMs)} y={top + 24} width={width}>
          <p className="text-muted-foreground">{barTime(hovered.ts, hovered.ts + bucketMs, completeUntil)}</p>
          <p className="font-medium">{amount(hovered.count)}</p>
          {parts.length > 1 &&
            hovered.count > 0 &&
            parts.map(({ label, color, of }) => (
              <p key={label} className="flex justify-between gap-4">
                <Key color={color}>{label}</Key>
                {format ? format(of(hovered)) : int(of(hovered))}
              </p>
            ))}
        </Tip>
      )}
    </div>
  )
}

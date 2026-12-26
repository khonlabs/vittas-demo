import { Toolbar } from '@base-ui/react/toolbar'
import type { Deploy } from '@vitthas/contracts'
import { useState } from 'react'
import { useWidth } from '~/hooks/use-width'
import { count, int, span } from '~/lib/format'
import { linear, niceMax, tickLabel, timeTicks } from '~/lib/scale'
import { DeployMarkers } from './deploy-markers'
import { Key } from './key'
import { Tip } from './tip'

const PAD = { left: 52, right: 18, top: 32, bottom: 24 }

type Bucket = { ts: number; count: number }

/** A share of every bar that has its own color. */
export type Part<B extends Bucket> = { label: string; color: string; of: (bucket: B) => number }

type CountChartProps<B extends Bucket> = {
  buckets: B[]
  bucketMs: number
  deploys?: Deploy[]
  label: string
  height?: number
  /** What is counted. */
  noun?: string
  /** For amounts that aren't a number of things, such as time. */
  format?: (amount: number) => string
  /** From the top of the bar down. Together they are the whole count. */
  parts?: Part<B>[]
  selected?: { from: number; to: number }
  onSelect?: (period: { from: number; to: number }) => void
}

const WHOLE: Part<Bucket>[] = [{ label: '', color: 'var(--critical)', of: ({ count }) => count }]

/** How many times something happened over time, or an amount that adds up from its parts. */
export function CountChart<B extends Bucket>({
  buckets,
  bucketMs,
  deploys = [],
  label,
  height = 190,
  noun = 'time',
  format,
  parts = WHOLE,
  selected,
  onSelect,
}: CountChartProps<B>) {
  const [ref, width] = useWidth<HTMLDivElement>(800)
  const [hover, setHover] = useState<number | null>(null)
  const from = buckets[0].ts
  const to = from + bucketMs * buckets.length
  const highest = niceMax(Math.max(...buckets.map((b) => b.count)))
  // Half a request doesn't exist, so an axis of counts has room for two
  const max = format ? highest : Math.max(2, highest)
  const amount = (n: number) => (format ? format(n) : count(n, noun))
  const x = linear([from, to], PAD.left, width - PAD.right)
  const y = linear([0, max], height - PAD.bottom, PAD.top)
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
        {[0, max / 2, max].map((v) => (
          <g key={v}>
            <line
              x1={PAD.left}
              x2={width - PAD.right}
              y1={y.at(v)}
              y2={y.at(v)}
              stroke={v ? 'var(--border)' : 'var(--axis)'}
            />
            {(format || Number.isInteger(v)) && (
              <text x={PAD.left - 8} y={y.at(v) + 4} textAnchor="end" fill="var(--muted-foreground)">
                {format ? format(v) : int(v)}
              </text>
            )}
          </g>
        ))}
        {timeTicks([from, to], width - PAD.left - PAD.right).map((t) => (
          <text key={t} x={x.at(t)} y={height - 6} textAnchor="middle" fill="var(--muted-foreground)">
            {tickLabel(t)}
          </text>
        ))}
        {selected && (
          <rect
            x={x.at(selected.from)}
            y={PAD.top}
            width={x.at(selected.to) - x.at(selected.from)}
            height={height - PAD.top - PAD.bottom}
            fill="var(--accent)"
          />
        )}
        {hovered && (
          <rect
            x={x.at(hovered.ts)}
            y={PAD.top}
            width={x.at(from + bucketMs) - x.at(from)}
            height={height - PAD.top - PAD.bottom}
            fill="var(--muted)"
          />
        )}
        {buckets.map((bucket) => {
          let below = bucket.count
          return parts.map(({ label, color, of }) => {
            const size = of(bucket)
            const top = below
            below -= size
            return (
              size > 0 && (
                <rect
                  key={`${bucket.ts} ${label}`}
                  x={x.at(bucket.ts) + 1}
                  y={y.at(top)}
                  width={Math.max(1, x.at(bucket.ts + bucketMs) - x.at(bucket.ts) - 2)}
                  height={y.at(below) - y.at(top)}
                  fill={color}
                />
              )
            )
          })
        })}
      </svg>
      {onSelect && (
        // One stop for the keyboard, then the arrow keys move from bar to bar
        <Toolbar.Root aria-label={`Pick a time in ${label.toLowerCase()}`} onBlur={() => setHover(null)}>
          {buckets.map((bucket, i) => (
            <Toolbar.Button
              key={bucket.ts}
              aria-label={`${span(bucket.ts, bucket.ts + bucketMs)}, ${amount(bucket.count)}`}
              className="absolute cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring"
              style={{
                left: x.at(bucket.ts),
                width: x.at(bucket.ts + bucketMs) - x.at(bucket.ts),
                top: PAD.top,
                height: height - PAD.top - PAD.bottom,
              }}
              onFocus={() => setHover(i)}
              onClick={() => onSelect({ from: bucket.ts, to: bucket.ts + bucketMs })}
            />
          ))}
        </Toolbar.Root>
      )}
      <DeployMarkers deploys={deploys} x={x.at} width={width} height={height - PAD.bottom} />
      {hovered && (
        <Tip x={x.at(hovered.ts + bucketMs)} y={PAD.top + 24} width={width}>
          <p className="text-muted-foreground">{span(hovered.ts, hovered.ts + bucketMs)}</p>
          <p className="font-medium">{amount(hovered.count)}</p>
          {parts.length > 1 &&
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

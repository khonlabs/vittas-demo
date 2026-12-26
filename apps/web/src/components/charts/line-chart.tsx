import type { Deploy } from '@vitthas/contracts'
import { useState } from 'react'
import { useWidth } from '~/hooks/use-width'
import { span } from '~/lib/format'
import { linear, linePath, niceMax, tickLabel, timeTicks } from '~/lib/scale'
import { DeployMarkers } from './deploy-markers'
import { Key } from './key'
import { Tip } from './tip'

const PAD = { left: 72, right: 18, top: 32, bottom: 24 }

export type Line = {
  /** Empty when there is nothing to tell it apart from. */
  name: string
  color: string
  values: (number | null)[]
}

type LineChartProps = {
  lines: Line[]
  from: number
  bucketMs: number
  format: (value: number) => string
  deploys?: Deploy[]
  label: string
  height?: number
}

/** Values that change over time, one line for each thing that was measured. */
export function LineChart({
  lines,
  from,
  bucketMs,
  format,
  deploys = [],
  label,
  height = 300,
}: LineChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>(800)
  const [hover, setHover] = useState<number | null>(null)
  const slots = lines[0]?.values.length ?? 0
  const to = from + bucketMs * slots
  const shown = lines.flatMap(({ values }) => values.map((v) => v ?? 0))
  const highest = Math.max(0, ...shown)
  const lowest = Math.min(0, ...shown)
  const max = highest > 0 || lowest === 0 ? niceMax(highest) : 0
  const min = lowest < 0 ? -niceMax(-lowest) : 0
  const ticks = [min, min < 0 && max > 0 ? 0 : (min + max) / 2, max]
  const x = linear([from, to], PAD.left, width - PAD.right)
  const y = linear([min, max], height - PAD.bottom, PAD.top)
  /** A value stands for a whole period, so its point is in the middle. */
  const at = (slot: number) => x.at(from + (slot + 0.5) * bucketMs)
  const hovered = hover !== null && hover < slots ? hover : undefined
  return (
    <div
      ref={ref}
      className="relative overflow-x-clip"
      style={{ height }}
      onPointerMove={(e) => {
        const slot = Math.floor(
          (x.invert(e.clientX - e.currentTarget.getBoundingClientRect().left) - from) / bucketMs,
        )
        setHover(slot >= 0 && slot < slots ? slot : null)
      }}
      onPointerLeave={() => setHover(null)}
    >
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={label}
        className="absolute inset-0 text-xs tabular-nums"
      >
        {ticks.map((v) => (
          <g key={v}>
            <line
              x1={PAD.left}
              x2={width - PAD.right}
              y1={y.at(v)}
              y2={y.at(v)}
              stroke={v ? 'var(--border)' : 'var(--axis)'}
            />
            <text x={PAD.left - 8} y={y.at(v) + 4} textAnchor="end" fill="var(--muted-foreground)">
              {format(v)}
            </text>
          </g>
        ))}
        {timeTicks([from, to], width - PAD.left - PAD.right).map((t) => (
          <text key={t} x={x.at(t)} y={height - 6} textAnchor="middle" fill="var(--muted-foreground)">
            {tickLabel(t)}
          </text>
        ))}
        {hovered !== undefined && (
          <line
            x1={at(hovered)}
            x2={at(hovered)}
            y1={PAD.top}
            y2={height - PAD.bottom}
            stroke="var(--axis)"
          />
        )}
        <g fill="none" strokeWidth={2} strokeLinejoin="bevel" strokeLinecap="square">
          {lines.map(({ name, color, values }) => (
            <path
              key={name}
              d={linePath(values.map((v, slot) => (v === null ? null : [at(slot), y.at(v)])))}
              stroke={color}
            />
          ))}
        </g>
        {hovered !== undefined &&
          lines.map(({ name, color, values }) => {
            const value = values[hovered]
            return (
              value != null && (
                <rect
                  key={name}
                  x={at(hovered) - 4}
                  y={y.at(value) - 4}
                  width={8}
                  height={8}
                  fill={color}
                  stroke="var(--card)"
                  strokeWidth={2}
                />
              )
            )
          })}
      </svg>
      <DeployMarkers deploys={deploys} x={x.at} width={width} height={height - PAD.bottom} />
      {hovered !== undefined && (
        <Tip x={at(hovered)} y={PAD.top + 24} width={width}>
          <p className="text-muted-foreground">
            {span(from + hovered * bucketMs, from + (hovered + 1) * bucketMs)}
          </p>
          {lines.map(({ name, color, values }) => (
            <p key={name} className="flex justify-between gap-4">
              {name && <Key color={color}>{name}</Key>}
              <span className="font-medium">
                {values[hovered] == null ? 'No data' : format(values[hovered])}
              </span>
            </p>
          ))}
        </Tip>
      )}
    </div>
  )
}

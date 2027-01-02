import type { Deploy } from '@vittas/contracts'
import { completeBars } from '@vittas/core/time-range'
import { useState } from 'react'
import { useWidth } from '~/hooks/use-width'
import { barTime } from '~/lib/format'
import { areaPath, INCOMPLETE_OPACITY, linear, linePath, niceMax, type Point, splitLine } from '~/lib/scale'
import { PLOT_LEFT, plotTop, TimeAxis, TIMES_HEIGHT, ValueAxis } from './axes'
import { DeployMarkers } from './deploy-markers'
import { Key } from './key'
import { type Period, PickTime, SelectedPeriod } from './pick-time'
import { Tip } from './tip'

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
  /** Lines are lighter after this, because not everything has arrived. */
  completeUntil: number
  format: (value: number) => string
  deploys?: Deploy[]
  label: string
  height?: number
  selected?: Period
  onSelect?: (period: Period) => void
}

/** Values that change over time, one line for each thing that was measured. */
export function LineChart({
  lines,
  from,
  bucketMs,
  completeUntil,
  format,
  deploys = [],
  label,
  height = 300,
  selected,
  onSelect,
}: LineChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>(800)
  const [hover, setHover] = useState<number | null>(null)
  const slots = lines[0]?.values.length ?? 0
  const to = from + bucketMs * slots
  const complete = completeBars({ from, bucketMs, buckets: slots, completeUntil })
  const shown = lines.flatMap(({ values }) => values.map((v) => v ?? 0))
  const highest = Math.max(0, ...shown)
  const lowest = Math.min(0, ...shown)
  const max = highest > 0 || lowest === 0 ? niceMax(highest) : 0
  const min = lowest < 0 ? -niceMax(-lowest) : 0
  const ticks = [min, min < 0 && max > 0 ? 0 : (min + max) / 2, max]
  const top = plotTop(deploys)
  const bottom = height - TIMES_HEIGHT
  const x = linear([from, to], PLOT_LEFT, width)
  const y = linear([min, max], bottom, top)
  /** A value stands for a whole period, so its point is in the middle. */
  const at = (slot: number) => x.at(from + (slot + 0.5) * bucketMs)
  const pointsOf = ({ values }: Line) =>
    values.map((v, slot): Point | null => (v === null ? null : [at(slot), y.at(v)]))
  const hovered = hover !== null && hover < slots ? hover : undefined
  const read = (value: number | null) => (value === null ? 'No data' : format(value))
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
        <ValueAxis values={ticks} y={y.at} width={width} format={format} />
        <TimeAxis domain={[from, to]} x={x.at} width={width} height={height} />
        {selected && <SelectedPeriod period={selected} x={x.at} top={top} height={bottom - top} />}
        {hovered !== undefined && (
          <line x1={at(hovered)} x2={at(hovered)} y1={top} y2={bottom} stroke="var(--axis)" />
        )}
        {lines.length === 1 && (
          <path
            d={areaPath(splitLine(pointsOf(lines[0]), complete).complete, y.at(0))}
            fill={lines[0].color}
            opacity={0.12}
          />
        )}
        <g fill="none" strokeWidth={1.75} strokeLinejoin="bevel" strokeLinecap="square">
          {lines.map((line) => {
            const parts = splitLine(pointsOf(line), complete)
            return (
              <g key={line.name} stroke={line.color}>
                <path d={linePath(parts.complete)} />
                <path d={linePath(parts.incomplete)} opacity={INCOMPLETE_OPACITY} />
              </g>
            )
          })}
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
                  stroke="var(--surface)"
                  strokeWidth={2}
                />
              )
            )
          })}
      </svg>
      {onSelect && (
        <PickTime
          label={label}
          parts={Array.from({ length: slots }, (_, slot) => ({
            ts: from + slot * bucketMs,
            text: lines.map(({ name, values }) => `${name} ${read(values[slot])}`.trim()).join(', '),
          }))}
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
      {hovered !== undefined && (
        <Tip x={at(hovered)} y={top + 24} width={width}>
          <p className="text-muted-foreground">
            {barTime(from + hovered * bucketMs, from + (hovered + 1) * bucketMs, completeUntil)}
          </p>
          {lines.map(({ name, color, values }) => (
            <p key={name} className="flex justify-between gap-4">
              {name && <Key color={color}>{name}</Key>}
              <span className="font-medium">{read(values[hovered])}</span>
            </p>
          ))}
        </Tip>
      )}
    </div>
  )
}

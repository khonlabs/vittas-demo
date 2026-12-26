import { type ReactNode, useState } from 'react'
import { useWidth } from '~/hooks/use-width'
import { linear, niceMax } from '~/lib/scale'
import { Tip } from './tip'

const PAD = { left: 62, right: 8, top: 16, bottom: 24 }
const BAR_MAX = 24
/** Between the parts of a bar, so parts with a similar shade stay apart */
const GAP = 2
/** In the font of the labels, where all characters are equally wide */
const CHARACTER_WIDTH = 7.2
const LABEL_GAP = 12

export type Bar = {
  key: string
  /** Below the bar, when there is room */
  label: string
  /** From the bottom up */
  parts: { color: string; value: number }[]
  tip: ReactNode
}

type BarChartProps = {
  bars: Bar[]
  /** What the chart shows, for a screen reader. The numbers have to be on the page as text too. */
  label: string
  format: (value: number) => string
  /** A dashed line across all bars, such as a limit */
  line?: { value: number; label: string }
  height?: number
}

const heightOf = ({ parts }: Bar) => parts.reduce((sum, { value }) => sum + value, 0)

/** One bar for each day or month, made of parts. */
export function BarChart({ bars, label, format, line, height = 220 }: BarChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>(800)
  const [hover, setHover] = useState<number | null>(null)
  const max = niceMax(Math.max(...bars.map(heightOf), line?.value ?? 0))
  const y = linear([0, max], height - PAD.bottom, PAD.top)
  const slot = (width - PAD.left - PAD.right) / bars.length
  const barWidth = Math.max(1, Math.min(BAR_MAX, slot - GAP))
  const labelWidth = Math.max(...bars.map((bar) => bar.label.length)) * CHARACTER_WIDTH + LABEL_GAP
  const labelEvery = Math.ceil(labelWidth / slot)
  const left = (index: number) => PAD.left + index * slot
  const hovered = hover === null ? undefined : bars[hover]
  return (
    <div
      ref={ref}
      className="relative overflow-x-clip"
      style={{ height }}
      onPointerMove={({ clientX, currentTarget }) => {
        const index = Math.floor((clientX - currentTarget.getBoundingClientRect().left - PAD.left) / slot)
        setHover(bars[index] ? index : null)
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
        {hover !== null && hovered && (
          <rect x={left(hover)} y={PAD.top} width={slot} height={y.at(0) - PAD.top} fill="var(--muted)" />
        )}
        {[0, max / 2, max].map((value) => (
          <g key={value}>
            <line
              x1={PAD.left}
              x2={width - PAD.right}
              y1={y.at(value)}
              y2={y.at(value)}
              stroke={value ? 'var(--border)' : 'var(--axis)'}
            />
            <text x={PAD.left - 8} y={y.at(value) + 4} textAnchor="end" fill="var(--muted-foreground)">
              {format(value)}
            </text>
          </g>
        ))}
        {bars.map((bar, index) => {
          let below = 0
          return (
            <g key={bar.key}>
              {bar.parts.map(({ color, value }) => {
                if (value <= 0) return null
                const bottom = y.at(below) - (below > 0 ? GAP : 0)
                below += value
                const top = Math.min(y.at(below), bottom - 1)
                return (
                  <rect
                    key={color}
                    x={left(index) + (slot - barWidth) / 2}
                    y={top}
                    width={barWidth}
                    height={bottom - top}
                    fill={color}
                  />
                )
              })}
              {index % labelEvery === 0 && left(index) + (slot + labelWidth) / 2 <= width && (
                <text
                  x={left(index) + slot / 2}
                  y={height - 6}
                  textAnchor="middle"
                  fill="var(--muted-foreground)"
                >
                  {bar.label}
                </text>
              )}
            </g>
          )
        })}
        {line && (
          <g>
            <line
              x1={PAD.left}
              x2={width - PAD.right}
              y1={y.at(line.value)}
              y2={y.at(line.value)}
              stroke="var(--muted-foreground)"
              strokeWidth={1.5}
              strokeDasharray="6 4"
            />
            <text
              x={PAD.left + 4}
              y={y.at(line.value) - 5}
              fill="var(--foreground)"
              stroke="var(--card)"
              strokeWidth={4}
              paintOrder="stroke"
            >
              {line.label}
            </text>
          </g>
        )}
      </svg>
      {hover !== null && hovered && (
        <Tip x={left(hover + 1)} y={PAD.top + 12} width={width}>
          {hovered.tip}
        </Tip>
      )}
    </div>
  )
}

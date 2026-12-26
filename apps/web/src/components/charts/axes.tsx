import { type Domain, tickLabel, timeTicks } from '~/lib/scale'

/** Where the bars and lines start. Left of it are the values of the grid, each above its own line. */
export const PLOT_LEFT = 56
/** The room for the times below the plot */
export const TIMES_HEIGHT = 24
/** The room above the plot, with or without the labels of deploys */
export const plotTop = (deploys: unknown[]) => (deploys.length > 0 ? 40 : 20)

/** A centered label this close to the edge would be cut off */
const EDGE = 20

type ValueAxisProps = {
  values: number[]
  y: (value: number) => number
  width: number
  format: (value: number) => string
}

/** Lines from edge to edge, so the chart lines up with everything above and below it. */
export const ValueAxis = ({ values, y, width, format }: ValueAxisProps) =>
  values.map((value) => (
    <g key={value}>
      <line x2={width} y1={y(value)} y2={y(value)} stroke={value ? 'var(--border)' : 'var(--axis)'} />
      {value !== 0 && (
        <text y={y(value) - 6} fill="var(--muted-foreground)">
          {format(value)}
        </text>
      )}
    </g>
  ))

type TimeAxisProps = { domain: Domain; x: (ts: number) => number; width: number; height: number }

export const TimeAxis = ({ domain, x, width, height }: TimeAxisProps) =>
  timeTicks(domain, x(domain[1]) - x(domain[0]))
    .filter((ts) => x(ts) > EDGE && x(ts) < width - EDGE)
    .map((ts) => (
      <text key={ts} x={x(ts)} y={height - 5} textAnchor="middle" fill="var(--muted-foreground)">
        {tickLabel(ts)}
      </text>
    ))

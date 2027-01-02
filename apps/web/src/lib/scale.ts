import { DAY, MIN } from './duration'
import { day, time } from './format'
import { viewerClock } from './time-zone'

export type Domain = readonly [from: number, to: number]

/** Latency spans several orders of magnitude, so a log axis shows normal and very slow requests together. */
export const LATENCY_DOMAIN: Domain = [3, 5000]
export const LATENCY_TICKS = [10, 100, 1000]

export function linear([from, to]: Domain, start: number, end: number) {
  const k = (end - start) / (to - from)
  return { at: (v: number) => start + (v - from) * k, invert: (p: number) => from + (p - start) / k }
}

export function log([from, to]: Domain, start: number, end: number) {
  const inner = linear([Math.log(from), Math.log(to)], start, end)
  return {
    at: (v: number) => inner.at(Math.log(Math.min(to, Math.max(from, v)))),
    invert: (p: number) => Math.exp(inner.invert(p)),
  }
}

/** The top of the axis, rounded to a readable number. */
export function niceMax(v: number) {
  if (v <= 0) return 1
  const base = 10 ** Math.floor(Math.log10(v))
  return [1, 1.5, 2, 3, 4, 5, 8, 10].map((m) => m * base).find((m) => m >= v)!
}

const STEPS = [
  ...[1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720].map((m) => m * MIN),
  ...[1, 2, 7, 14, 30, 60, 90].map((d) => d * DAY),
]

/** Round clock times for the viewer, far enough apart that labels don't collide. */
export function timeTicks([from, to]: Domain, width: number, minGap = 72) {
  const step = STEPS.find((s) => (s / (to - from)) * width >= minGap) ?? STEPS.at(-1)!
  return viewerClock().roundTimes(from, to, step)
}

/** Midnight shows the day that starts, so a range of several days can be read. */
export const tickLabel = (ts: number) => (time(ts) === '00:00' ? day(ts) : time(ts))

export type Point = [x: number, y: number]

/** What is below a line, down to `base`. It has the same gaps as the line. */
export function areaPath(points: (Point | null)[], base: number) {
  const runs: Point[][] = [[]]
  for (const point of points)
    if (point) runs.at(-1)!.push(point)
    else runs.push([])
  return runs
    .filter((run) => run.length > 0)
    .map((run) => `${linePath(run)}L${run.at(-1)![0].toFixed(1)},${base}L${run[0][0].toFixed(1)},${base}Z`)
    .join('')
}

/** A line that breaks where data is missing. A lone point still shows as a dot when line caps are square. */
export function linePath(points: (Point | null)[]) {
  let drawing = false
  return points
    .map((p) => {
      if (!p) {
        drawing = false
        return ''
      }
      const at = `${p[0].toFixed(1)},${p[1].toFixed(1)}`
      const s = drawing ? `L${at}` : `M${at}L${at}`
      drawing = true
      return s
    })
    .join('')
}

/** How bars and lines look where not everything has arrived */
export const INCOMPLETE_OPACITY = 0.4

/** A line up to its last complete point, and what goes on from there. */
export const splitLine = (points: (Point | null)[], complete: number) => ({
  complete: points.slice(0, complete),
  incomplete: complete < points.length ? points.slice(Math.max(0, complete - 1)) : [],
})

/** The step between ticks on a linear axis, ending in 1, 2 or 5. */
export function niceStep(rough: number) {
  const base = 10 ** Math.floor(Math.log10(rough))
  return [1, 2, 5, 10].map((m) => m * base).find((s) => s >= rough)!
}

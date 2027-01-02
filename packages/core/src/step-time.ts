import type { Span } from './span'

/** When something ran, by the clock of the process it ran in */
export type Timed = Pick<Span, 'service' | 'instance' | 'startMs' | 'durationMs'>

/** Clocks belong to machines. So the times of one process say nothing on another one, also when both run the same service. */
export const hasSameClock = (a: Timed, b: Timed) => a.service === b.service && a.instance === b.instance

type Interval = [start: number, end: number]

/** Total length of the periods, counting overlaps once, so work done at the same time is not subtracted twice */
export function covered(intervals: Interval[]) {
  let total = 0
  let reached = Number.NEGATIVE_INFINITY
  for (const [start, end] of intervals.toSorted((a, b) => a[0] - b[0])) {
    if (end <= reached) continue
    total += end - Math.max(start, reached)
    reached = end
  }
  return total
}

/**
 * How long after its parent a child started. With a clock of its own only its length is known, so it is put in the middle of the parent,
 * as if both network trips took equally long. One that lasts longer than the call to it started with the call.
 */
const offsetIn = (parent: Timed, child: Timed) =>
  hasSameClock(parent, child)
    ? child.startMs - parent.startMs
    : Math.max(0, parent.durationMs - child.durationMs) / 2

/** The time of a step that is not in its children. Only the part before `untilMs`, counted from its start, when nobody waited for the rest. */
export function selfTime(step: Timed, children: Timed[], untilMs = step.durationMs) {
  const end = Math.max(0, Math.min(untilMs, step.durationMs))
  const inside = (ms: number) => Math.min(Math.max(0, ms), end)
  const inChildren = covered(
    children.map((child) => {
      const start = offsetIn(step, child)
      return [inside(start), inside(start + child.durationMs)]
    }),
  )
  // Subtracting decimals can leave a tiny negative remainder
  return Math.max(0, end - inChildren)
}

/** The same moment, counted from the start of a child. Another process that goes on after the call to it ended works for nobody who waits. */
export const untilWithin = (parent: Timed, child: Timed, untilMs: number) =>
  (hasSameClock(parent, child) ? untilMs : Math.min(untilMs, parent.durationMs)) - offsetIn(parent, child)

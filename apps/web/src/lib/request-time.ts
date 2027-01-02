import type { TraceSummary } from '@vittas/contracts'
import { ms } from './format'

type Times = Pick<TraceSummary, 'duration' | 'openFor'>
type TimePart = { label: 'took' | 'answered in' | 'open for'; time: number }

/** The last bytes of an answer that was ready follow faster than this, and then nothing stayed open */
const STAYED_OPEN_MS = 1

export const hasStayedOpen = (openFor: number | null): openFor is number =>
  openFor !== null && openFor >= STAYED_OPEN_MS

/** How long a request took. For a stream that is two times: until its answer began, and how long it stayed open after that. */
export function timeParts({ duration, openFor }: Times): [TimePart] | [TimePart, TimePart] {
  if (!hasStayedOpen(openFor)) return [{ label: 'took', time: duration }]
  const open: TimePart = { label: 'open for', time: openFor }
  // Plain OpenTelemetry does not say when an answer began, which counts as at once
  return duration === 0 ? [open] : [{ label: 'answered in', time: duration }, open]
}

/** Such as "took 80 ms", or "answered in 40 ms, then open for 4 min 55 s" for a stream. */
export const timeInWords = (times: Times) =>
  timeParts(times)
    .map(({ label, time }) => `${label} ${ms(time)}`)
    .join(', then ')

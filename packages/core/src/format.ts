import { UNNAMED_ENVIRONMENT } from '@vittas/semantics'

/*
 * The web app, issue titles and alert messages written by the worker share these formats.
 * A number moves to the next unit when it rounds up to it, so nothing says "1000 ms".
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * 60 * MINUTE

export const int = (n: number) =>
  Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+$)/g, ',')

/** "1 request", "1,240 requests" */
export const count = (n: number, one: string, many = `${one}s`) => `${int(n)} ${n === 1 ? one : many}`

export function ms(n: number) {
  if (n === 0) return '0 ms'
  if (n < 0.1) return `${Math.max(1, Math.round(n * 1000))} µs`
  if (n < 9.95) return `${n.toFixed(1)} ms`
  if (n < 999.5) return `${Math.round(n)} ms`
  if (n < MINUTE - 5) return `${(n / 1000).toFixed(2)} s`
  if (n >= HOUR - 500) return duration(n)
  const seconds = Math.round(n / 1000)
  return [`${Math.floor(seconds / 60)} min`, seconds % 60 && `${seconds % 60} s`].filter(Boolean).join(' ')
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

/** Decimal units, as disks and cloud providers use them: 1 GB is 1,000,000,000 bytes */
export function bytes(n: number) {
  const rounded = Number(n.toPrecision(3))
  const unit = Math.min(rounded < 1 ? 0 : Math.floor(Math.log10(rounded) / 3), BYTE_UNITS.length - 1)
  const value = rounded / 1000 ** unit
  return `${unit === 0 || value >= 100 ? int(value) : Number(value.toPrecision(3))} ${BYTE_UNITS[unit]}`
}

export function percent(ratio: number) {
  if (ratio > 0 && ratio < 0.0005) return '<0.1%'
  if (ratio >= 0.995 && ratio < 1) return '>99%'
  return `${(ratio * 100).toFixed(ratio > 0 && ratio < 0.0995 ? 1 : 0)}%`
}

/** Writes points in time for one time zone. Without a name, that is the zone of this machine. */
export function clockIn(timeZone?: string) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  })
  // Put together here and not by Intl, whose order and punctuation differ between browsers and versions
  const read = (ts: number) =>
    Object.fromEntries(format.formatToParts(ts).map(({ type, value }) => [type, value])) as Record<
      Intl.DateTimeFormatPartTypes,
      string
    >
  const time = (ts: number) => {
    const { hour, minute } = read(ts)
    return `${hour}:${minute}`
  }
  const timeSec = (ts: number) => `${time(ts)}:${read(ts).second}`
  const day = (ts: number) => {
    const at = read(ts)
    return `${at.day} ${at.month}`
  }
  /** For something that can be more than a year ago */
  const date = (ts: number) => `${day(ts)} ${read(ts).year}`
  const sinceMidnight = (ts: number) => {
    const { hour, minute } = read(ts)
    return (Number(hour) * 60 + Number(minute)) * MINUTE + (ts % MINUTE)
  }
  return {
    time,
    timeSec,
    day,
    date,
    dateTime: (ts: number) => `${day(ts)} ${time(ts)}`,
    dateTimeSec: (ts: number) => `${day(ts)} ${timeSec(ts)}`,
    /** A period, such as "26 Dec 14:00–14:10", or "26 Dec 14:00 to 27 Dec 02:00" when it ends on another day. */
    span: (from: number, to: number) => {
      // A short period could otherwise start and end at the same minute
      const at = to - from < 10 * MINUTE && (from % MINUTE || to % MINUTE) ? timeSec : time
      return to - from < DAY && day(from) === day(to)
        ? `${day(from)} ${at(from)}–${at(to)}`
        : `${day(from)} ${at(from)} to ${day(to)} ${at(to)}`
    },
    /** Every point in [from, to] where the clock shows a multiple of `step`. A step of several days starts at the first midnight. */
    roundTimes: (from: number, to: number, step: number) => {
      const round = Math.min(step, DAY)
      const times: number[] = []
      // A day can have 23 or 25 hours, so a step can end next to a round time
      const nearest = (ts: number) => {
        const past = sinceMidnight(ts) % round
        return ts + (past < round / 2 ? -past : round - past)
      }
      const untilRound = (round - (sinceMidnight(from) % round)) % round
      for (let t = nearest(from + untilRound); t <= to; t = nearest(t + step)) times.push(t)
      return times
    },
    /** Such as "UTC" or "GMT+7". It can change with daylight saving time. */
    zone: (ts: number) => read(ts).timeZoneName,
  }
}
export type Clock = ReturnType<typeof clockIn>

/** How long something lasted, in the two largest units, such as "23 min", "1 h 5 min" or "2 d 3 h" */
export function duration(length: number) {
  const total = Math.max(1, Math.round(length / MINUTE))
  const [d, h, min] = [Math.floor(total / 1440), Math.floor((total % 1440) / 60), total % 60]
  const parts = d > 0 ? [d && `${d} d`, h && `${h} h`] : [h && `${h} h`, min && `${min} min`]
  return parts.filter(Boolean).join(' ')
}

export const minutes = (m: number) => (m % 60 === 0 ? count(m / 60, 'hour') : count(m, 'minute'))

/** Where a deploy went, to put right behind its version: " on staging". Nothing when the app does not say where it runs. */
export const deployedTo = ({ environment }: { environment: string }) =>
  environment === UNNAMED_ENVIRONMENT ? '' : ` on ${environment}`

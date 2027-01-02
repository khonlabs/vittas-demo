import type { Insight, LatestWork, Outage, Situation, Unchecked, Work } from '@vittas/contracts'
import { MAX_CHANCE } from './alert'
import { chanceOf, type Share } from './compare'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** Further back than this, a failure is not about now */
export const LATEST_MS = 60 * MINUTE
/** With this many failures, most of what the app does is broken */
const MOST = 0.5
/** The same limit as the alert template */
const SOME = 0.05

/** Nothing for this long is a silence. Shorter ones come with every restart. */
export const SILENT_AFTER_MS = 5 * MINUTE
/** The days before a silence say what is normal. In eight weeks an app that is used on most days had a quiet one too. */
export const USUAL_DAYS = 56
/** Four of each weekday are enough to see a rhythm in an app that is new */
const RHYTHM_DAYS = 28
/** With fewer days than this, one that was used at first and then only now and then would count as stopped */
const KNOWN_DAYS = 5
/** An app that gets fewer than this can also get none by accident */
const BUSY = 10
/** An app that only works on weekdays is busy on 5 of 7 days */
const MOST_DAYS = 2 / 3

export type MinuteCount = { ts: number; count: number; failures: number }
/** What came in on an earlier day, at the time of day at which it is silent now */
export type EarlierDay = { daysAgo: number; count: number }

export type WorkNow = {
  work: Work
  /** The minutes in `LATEST_MS` that had any, in time order */
  latest: MinuteCount[]
  /** The last minute that had any */
  lastAt: number
  /** Only needed for work that is silent. Without the days from before the project. */
  earlier: EarlierDay[]
}

/** Everything that says how a project is doing */
export type Signs = {
  outages: Outage[]
  /** One for each kind of work that the project ever did */
  work: WorkNow[]
  /** Sample data is sent once, so nobody misses more of it */
  isSample: boolean
  insights: Insight[]
  /** `urgent` are those that the app did not handle by itself */
  issues: { count: number; urgent: number; broken: number }
  firing: number
  /** Null while Vittas itself works */
  unchecked: Unchecked | null
}

/** Whether chance can't explain anymore on which side of the limit the failures are */
const isCertain = ({ count, failures }: Share, limit: number) => chanceOf(failures, count, limit) < MAX_CHANCE

/** Whether so many failed in a period that someone should know, also when no error says why */
export const failedOften = (share: Share) => share.failures > SOME * share.count && isCertain(share, SOME)

/**
 * Goes back from now until it is certain. A busy app is judged by its last minute, which also notices when an outage
 * has ended, and one with little to do by its last hour.
 */
function judge({ work, latest }: WorkNow, limit: number, now: number) {
  const seen: LatestWork = { work, minutes: 0, count: 0, failures: 0 }
  for (const { ts, count, failures } of latest.toReversed()) {
    seen.minutes = Math.max(1, Math.ceil((now - ts) / MINUTE))
    seen.count += count
    seen.failures += failures
    if (isCertain(seen, limit))
      return { seen, verdict: seen.failures > limit * seen.count ? ('above' as const) : ('below' as const) }
  }
  return { seen, verdict: seen.failures > limit * seen.count ? ('unsure' as const) : ('below' as const) }
}

function failuresOf(work: WorkNow, now: number): Situation[] {
  const most = judge(work, MOST, now)
  if (most.verdict === 'above') return [{ kind: 'failing', share: 'most', ...most.seen }]
  const { seen, verdict } = judge(work, SOME, now)
  if (verdict === 'above') return [{ kind: 'failing', share: 'some', ...seen }]
  return verdict === 'unsure' ? [{ kind: 'unsure', ...seen }] : []
}

const medianOf = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) / 2)]!

const isBusy = ({ count }: EarlierDay) => count >= BUSY
const isQuiet = ({ count }: EarlierDay) => count === 0
const medianDay = (days: EarlierDay[]) => medianOf(days.map(({ count }) => count))

/** The earlier days that are on the same weekday as the one that began so many days ago */
const onWeekdayOf = (earlier: EarlierDay[], ago: number) =>
  earlier.filter(({ daysAgo }) => daysAgo % 7 === ago % 7)

/** Whether nothing at all came in on so many days in a row, although that was rare before */
function hasStopped(earlier: EarlierDay[], silentDays: number) {
  const quiet = earlier.filter(isQuiet).length
  // The rule of succession: each further quiet day makes the next one likelier
  let chance = 1
  for (let day = 0; day < silentDays; day++) chance *= (quiet + day + 1) / (earlier.length + day + 2)
  return earlier.length >= KNOWN_DAYS && chance < MAX_CHANCE
}

/** Whether each weekday was the same in every week. By chance that hardly happens, and the less the more weeks there are. */
const hasRhythm = (earlier: EarlierDay[]) =>
  earlier.length >= RHYTHM_DAYS &&
  [...Map.groupBy(earlier, ({ daysAgo }) => daysAgo % 7).values()].every(
    (days) => !(days.some(isBusy) && days.some(isQuiet)),
  )

/**
 * How much normally comes in while it is silent now. Zero when being silent at this time is normal, and null when nobody knows.
 *
 * An app is missed right away when it has a rhythm, so a shop that is closed on Sundays is as quiet as always. Without one
 * it has to be silent for days, or an app that is used now and then would be missed each time nobody uses it.
 */
export function usualOf(
  { earlier, lastAt }: Pick<WorkNow, 'earlier' | 'lastAt'>,
  now: number,
): number | null {
  const silentDays = Math.max(1, Math.floor((now - lastAt) / DAY))
  if (hasStopped(earlier, silentDays)) return medianDay(earlier) || null
  const sameWeekdays = Array.from({ length: Math.min(silentDays, 7) }, (_, ago) => onWeekdayOf(earlier, ago))
  if (sameWeekdays.some((days) => days.length === 0)) return null
  const missed = sameWeekdays.find((days) => days.every(isBusy))
  if (!missed) return 0
  if (hasRhythm(earlier)) return medianDay(missed)
  return earlier.filter(isBusy).length / earlier.length >= MOST_DAYS ? null : 0
}

/** The part of a silence to compare with earlier days, and the first of them that was not silent itself */
export function silenceToCompare(lastAt: number, now: number) {
  const silentMs = now - lastAt
  return { lengthMs: Math.min(silentMs, DAY), fromDaysAgo: Math.max(1, Math.ceil(silentMs / DAY)) }
}

export const isSilent = ({ lastAt }: Pick<WorkNow, 'lastAt'>, now: number) => now - lastAt >= SILENT_AFTER_MS

/** Whether silence says nothing about the app. While Vittas stores nothing or has stopped, the fault is its own. */
const isSilenceExplained = ({ isSample, unchecked }: Signs) =>
  isSample || unchecked?.why === 'disk' || unchecked?.why === 'stopped'

/** What is left when nothing is wrong. Something that nobody can judge is not called fine. */
function calmOf(signs: Signs, now: number): Situation {
  const { work } = signs
  if (isSilenceExplained(signs) || work.some((one) => !isSilent(one, now)))
    return { kind: 'fine', silence: null }
  const last = work.toSorted((a, b) => b.lastAt - a.lastAt)[0]
  if (!last) return { kind: 'quiet', silence: null }
  const silence = { work: last.work, since: last.lastAt }
  return { kind: work.some((one) => usualOf(one, now) === null) ? 'quiet' : 'fine', silence }
}

/** The worst first. What is broken now comes before what got worse some time ago, and what was measured before what someone set a limit for. */
const ORDER = [
  'down',
  'most failing',
  'silent',
  'regressed',
  'some failing',
  'issues',
  'alerts',
  'unsure',
  'unchecked',
  'quiet',
  'fine',
]
const rankOf = (situation: Situation) =>
  ORDER.indexOf(situation.kind === 'failing' ? `${situation.share} failing` : situation.kind)

/** The one thing to say about a project right now */
export function situationOf(signs: Signs, now: number): Situation {
  const { outages, work, insights, issues, firing, unchecked } = signs
  const found: Situation[] = [calmOf(signs, now)]
  if (outages.length > 0) found.push({ kind: 'down', addresses: outages })
  for (const one of work) {
    // On a full disk the failures before it are the last ones that Vittas knows of, whatever the app does now
    if (unchecked?.why === 'disk' && isSilent(one, now)) continue
    const usual = isSilenceExplained(signs) || !isSilent(one, now) ? 0 : usualOf(one, now)
    // What came in before the silence doesn't say how things are now
    if (usual) {
      const minutes = Math.floor(silenceToCompare(one.lastAt, now).lengthMs / MINUTE)
      found.push({ kind: 'silent', work: one.work, since: one.lastAt, usual, minutes })
    } else found.push(...failuresOf(one, now))
  }
  if (insights.length > 0) found.push({ kind: 'regressed', insights })
  // An error that the app handled is no trouble right now
  if (issues.urgent > 0) found.push({ kind: 'issues', count: issues.count, broken: issues.broken })
  if (firing > 0) found.push({ kind: 'alerts', count: firing })
  if (unchecked) found.push({ kind: 'unchecked', ...unchecked })
  return found.toSorted((a, b) => rankOf(a) - rankOf(b))[0]!
}

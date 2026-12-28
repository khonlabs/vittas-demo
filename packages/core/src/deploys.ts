import type { Deploy } from '@vittas/contracts'
import { MIN_SAMPLES } from './compare'

const MINUTE = 60_000

/** Long enough for the instances of one version to finish while those of the next one start */
export const SETTLED_MS = 5 * MINUTE

/** A version of a service in one environment, and when its first and latest request came. Empty when the app does not send `service.version`. */
export type SeenVersion = Pick<Deploy, 'service' | 'environment' | 'version'> & {
  firstSeen: number
  lastSeen: number
}

type Place = Pick<Deploy, 'service' | 'environment'>
type Moment = Pick<Deploy, 'version' | 'ts'>

/** For a filter: only what belongs to this service in this environment, which the functions below expect */
export const isAt = (place: Place) => (item: Place) =>
  item.service === place.service && item.environment === place.environment

const byTime = <Item extends { ts: number }>(deploys: Item[]) => deploys.toSorted((a, b) => a.ts - b.ts)

/**
 * The deploy that already brought this version at about this time. A deploy is a change of the version that runs,
 * so the same version right before or right after is the same deploy, seen by CI and by the worker.
 */
export function sameDeploy<Item extends Moment>(deploys: Item[], { version, ts }: Moment): Item | undefined {
  const ordered = byTime(deploys)
  const [before, after] = [
    ordered.findLast((deploy) => deploy.ts <= ts),
    ordered.find((deploy) => deploy.ts > ts),
  ]
  return [before, after].find((deploy) => deploy?.version === version)
}

/** The deploy that a request ran on. Without a version, the last one before it. */
export function deployAt<Item extends Moment & Pick<Deploy, 'previousVersion'>>(
  deploys: Item[],
  { version, ts }: Moment,
): Item | undefined {
  const ordered = byTime(deploys)
  const last = ordered.findLast((deploy) => deploy.ts <= ts && (!version || deploy.version === version))
  if (last || !version) return last
  const known = ordered.find((deploy) => deploy.version === version || deploy.previousVersion === version)
  // CI may report after the new version has started taking requests. A version that another one replaced
  // ran before the deploys we know, so what comes after that is a rollback.
  return known?.version === version ? known : undefined
}

/** The version that answers now, and since when. While two of them do, it is the one deployed last. */
export function runningVersion(seen: SeenVersion[], deploys: Moment[]) {
  const latest = seen.toSorted((a, b) => b.lastSeen - a.lastSeen)[0]
  const running = new Set(
    seen.flatMap(({ version, lastSeen }) =>
      latest && lastSeen > latest.lastSeen - SETTLED_MS ? version : [],
    ),
  )
  // Requests that say no version can be from any deploy
  const deploy = byTime(deploys).findLast(({ version }) => running.has(version) || running.has(''))
  return { version: deploy?.version ?? latest?.version ?? '', since: deploy?.ts ?? 0 }
}

/** The last deploy that requests ran on. CI can report a version before it runs, or one that the app calls something else. */
export const lastDeployThatRan = <Item extends Moment>(deploys: Item[], seen: SeenVersion[]) =>
  byTime(deploys).findLast(({ version, ts }) =>
    seen.some((candidate) => candidate.version === version && candidate.lastSeen >= ts),
  )

export type VersionMinute = { minute: number; version: string; requests: number }
/** A time in which one version answered every request, from its first to its last minute */
type Stretch = { version: string; from: number; to: number; requests: number }

function stretchesOf(minutes: VersionMinute[]) {
  const stretches: Stretch[] = []
  let interrupted = false
  for (const [minute, [first, ...others]] of Map.groupBy(minutes, (row) => row.minute)) {
    const { version, requests } = first!
    const last = stretches.at(-1)
    if (others.length > 0) interrupted = true
    else if (last?.version === version && !interrupted) {
      last.to = minute
      last.requests += requests
    } else {
      stretches.push({ version, from: minute, to: minute, requests })
      interrupted = false
    }
  }
  return stretches
}

/** While two versions share the requests, one of them can answer a few in a row by chance, but not this many */
const isCertain = ({ from, to, requests }: Stretch) => to - from >= SETTLED_MS && requests >= MIN_SAMPLES

/**
 * Whether another version took over from the one deployed last, by the requests per minute since that deploy, oldest first.
 * At some point only the deployed version answered, which is `before`, and now only the other one does.
 *
 * A version that never stopped answering did not come back. That is the end of a canary release or of a deploy that was cancelled halfway.
 */
export function takeoverFrom(deployed: string, minutes: VersionMinute[]) {
  const stretches = stretchesOf(minutes)
  const now = stretches.at(-1)
  const before = stretches.findLast((stretch) => stretch.version === deployed && isCertain(stretch))
  if (!now || !before || now.version === deployed || !isCertain(now)) return null
  return now.to === minutes.at(-1)!.minute ? { version: now.version, before } : null
}

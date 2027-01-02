import type { Insight, Situation, Work } from '@vittas/contracts'
import { count, dateTime } from './format'
import { byImpact, describeChange, VERDICT } from './route-change'
import type { Tone } from './tone'
import { describeOutage } from './uptime'
import { WORK } from './work'

/** More than two routes don't fit in a title */
const ROUTES_NAMED = 2

export const pluralOf = (work: Work) => `${WORK[work].noun}s`

/** The worst change of each route first. The same one can be worse in several environments, or after several deploys. */
export const worstChanges = (insights: Insight[]) =>
  [
    ...Map.groupBy(
      insights.toSorted((a, b) => byImpact(a.route, b.route)),
      ({ route }) => route.routeId,
    ).values(),
  ].map(([worst]) => worst!)

function describeRegressions(insights: Insight[]) {
  const routes = worstChanges(insights)
  const named = routes
    .slice(0, ROUTES_NAMED)
    .map(({ route }) => `${route.method} ${route.path} is ${describeChange(route)}`)
    .join(' and ')
  const rest = routes.length - ROUTES_NAMED
  return rest > 0 ? `${named}, and ${count(rest, 'more route')} got worse` : named
}

/** How a project is doing right now, in one sentence */
export function titleOf(situation: Situation) {
  switch (situation.kind) {
    case 'down':
      return describeOutage(situation.addresses)
    case 'failing': {
      const { work, share, failures, count } = situation
      return `${failures === count ? 'All' : share === 'most' ? 'Most' : 'Some'} ${pluralOf(work)} are failing`
    }
    case 'silent':
      return `No ${pluralOf(situation.work)} since ${dateTime(situation.since)}`
    case 'regressed':
      return describeRegressions(situation.insights)
    case 'issues':
      return count(situation.count, 'open issue')
    case 'alerts':
      return `${count(situation.count, 'alert')} firing`
    case 'unsure':
      return `${situation.failures} of ${count(situation.count, WORK[situation.work].noun)} failed`
    case 'unchecked':
      if (situation.why === 'disk') return 'The disk of Vittas is full'
      return situation.since === null ? 'Not checked yet' : `Not checked since ${dateTime(situation.since)}`
    case 'quiet':
      return situation.silence
        ? `No ${pluralOf(situation.silence.work)} since ${dateTime(situation.silence.since)}`
        : 'No recent requests'
    case 'fine':
      return 'Everything looks fine'
  }
}

export function toneOf(situation: Situation): Tone {
  switch (situation.kind) {
    case 'down':
    case 'failing':
    case 'silent':
    case 'alerts':
      return 'critical'
    case 'regressed':
      return VERDICT[worstChanges(situation.insights)[0]!.route.verdict].tone
    case 'issues':
      return situation.broken > 0 ? 'critical' : 'warn'
    case 'unchecked':
      return 'warn'
    case 'unsure':
    case 'quiet':
      return 'neutral'
    case 'fine':
      return 'good'
  }
}

/** Someone should look at the app. Vittas that doesn't look itself is something else, and the banner says so. */
export const isWrong = (situation: Situation) =>
  situation.kind !== 'unchecked' && ['critical', 'warn'].includes(toneOf(situation))

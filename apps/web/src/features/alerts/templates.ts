import type { AlertRule } from '@vittas/contracts'
import { placeOf, type Watch, WATCHES } from './conditions'

export type AlertTemplate = {
  name: string
  /** It watches every route until someone picks one */
  watch: Watch
  /** Why someone wants to know. The condition is shown next to it, so it isn't repeated here. */
  why: string
  /** For every project. The others are for teams that want something louder or quieter. */
  recommended: boolean
}

/** Rules that suit any backend, the most useful first */
export const ALERT_TEMPLATES: AlertTemplate[] = [
  {
    name: 'New issues',
    watch: WATCHES.newIssue,
    why: 'Something broke or got slower in a way it never did before, or came back after you resolved it.',
    recommended: true,
  },
  {
    name: 'Requests are failing',
    watch: WATCHES.errorRate,
    why: 'Users are seeing errors right now. A few failed requests are normal, so this waits until Vittas is sure.',
    recommended: true,
  },
  {
    name: 'Requests are slow',
    watch: WATCHES.p95,
    why: 'The slowest 1 in 20 requests take long enough for people to notice the wait.',
    recommended: true,
  },
  {
    name: 'App is down',
    watch: WATCHES.down,
    why: 'Nobody can reach it, and an app that is down sends no errors. Add its address on the Uptime page first.',
    recommended: true,
  },
  {
    name: 'Major outage',
    watch: { ...WATCHES.errorRate, threshold: 25 },
    why: 'A large part of the app is down. Send it where someone looks right away.',
    recommended: false,
  },
  {
    name: 'New errors only',
    watch: { metric: 'newIssue', kinds: ['error', 'error_rate_regression'] },
    why: 'Use it in place of New issues when what is only slower can wait until someone opens Vittas.',
    recommended: false,
  },
]

/**
 * The templates for what no rule watches on every route yet, at least in the environment that users are on.
 * A rule that is turned off counts, because someone chose that.
 */
export function unusedTemplates(rules: Pick<AlertRule, 'condition'>[], main: string | null) {
  const everywhere = rules.filter(({ condition }) => {
    const place = placeOf(condition)
    return !place || (place.routeId === null && (place.environment === null || place.environment === main))
  })
  return ALERT_TEMPLATES.filter(
    ({ watch }) => !everywhere.some(({ condition }) => condition.metric === watch.metric),
  )
}

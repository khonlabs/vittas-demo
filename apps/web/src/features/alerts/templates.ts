import type { AlertInput, AlertRule } from '@vittas/contracts'
import { mainEnvironment } from '@vittas/core/environment'

export type AlertTemplate = {
  /** Everything but the destination. It watches every route until someone picks one. */
  rule: Pick<AlertInput, 'name' | 'metric' | 'threshold' | 'windowMinutes'>
  /** Why someone wants to know. The limit is shown next to it, so it isn't repeated here. */
  why: string
  /** For every project. The others are for teams that want something louder or quieter. */
  recommended: boolean
}

/** Rules that suit any backend, the most useful first */
export const ALERT_TEMPLATES: AlertTemplate[] = [
  {
    rule: { name: 'New error', metric: 'newError', threshold: 1, windowMinutes: 15 },
    why: 'Something broke in a way it never did before, or came back after you resolved it.',
    recommended: true,
  },
  {
    rule: { name: 'Requests are failing', metric: 'errorRate', threshold: 5, windowMinutes: 15 },
    why: 'Users are seeing errors right now. A few failed requests are normal, so this waits until there are many.',
    recommended: true,
  },
  {
    rule: { name: 'Requests are slow', metric: 'p95', threshold: 1000, windowMinutes: 15 },
    why: 'The slowest 1 in 20 requests take long enough for people to notice the wait.',
    recommended: true,
  },
  {
    rule: { name: 'App is down', metric: 'down', threshold: 1, windowMinutes: 15 },
    why: 'Nobody can reach it, and an app that is down sends no errors. Add its address on the Uptime page first.',
    recommended: true,
  },
  {
    rule: { name: 'Major outage', metric: 'errorRate', threshold: 25, windowMinutes: 15 },
    why: 'A large part of the app is down. Send it where someone looks right away.',
    recommended: false,
  },
  {
    rule: { name: 'Many new errors at once', metric: 'newError', threshold: 5, windowMinutes: 15 },
    why: 'Often a bad deploy. Use it in place of New error when a message for each error is too much.',
    recommended: false,
  },
]

/**
 * The templates for what no rule watches on every route yet, at least in the environment that users are on.
 * A rule that is turned off counts, because someone chose that.
 */
export function unusedTemplates(
  rules: Pick<AlertRule, 'metric' | 'environment' | 'routeId'>[],
  environments: string[],
) {
  const main = mainEnvironment(environments)
  const everywhere = rules.filter(
    ({ environment, routeId }) => routeId === null && (environment === null || environment === main),
  )
  return ALERT_TEMPLATES.filter(({ rule }) => !everywhere.some(({ metric }) => metric === rule.metric))
}

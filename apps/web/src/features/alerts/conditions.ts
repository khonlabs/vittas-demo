import type { AlertCondition, AlertMetric } from '@vittas/contracts'
import { ISSUE_KINDS } from '@vittas/core/issue-kind'

/** Which requests or issues a rule is about */
type Place = { environment: string | null; routeId: string | null }
type WithoutPlace<Condition> = Condition extends unknown ? Omit<Condition, keyof Place> : never
/** A condition before someone says where it counts */
export type Watch = WithoutPlace<AlertCondition>

/** What the form starts with when someone picks what to watch */
export const WATCHES = {
  newIssue: { metric: 'newIssue', kinds: ISSUE_KINDS },
  errorRate: { metric: 'errorRate', threshold: 5, windowMinutes: 15 },
  p95: { metric: 'p95', threshold: 1000, windowMinutes: 15 },
  down: { metric: 'down' },
} satisfies Record<AlertMetric, Watch>

/** An address is in no environment and has no route */
export const watchAt = (watch: Watch, { environment, routeId }: Place): AlertCondition =>
  watch.metric === 'down' ? watch : { ...watch, environment, routeId }

/** Null for a rule about addresses */
export const placeOf = (condition: AlertCondition): Place | null =>
  condition.metric === 'down' ? null : condition

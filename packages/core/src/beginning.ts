import type { Deploy, Issue } from '@vittas/contracts'
import { duration } from './format'

export type Beginning = Pick<Issue, 'firstSeen' | 'reopenedAt' | 'worsenedAt'>

/** When the trouble that someone has to look at now started */
export const startedAt = ({ firstSeen, reopenedAt, worsenedAt }: Beginning) =>
  worsenedAt ?? reopenedAt ?? firstSeen

const SAME_MOMENT = 30_000

/**
 * How long after a deploy, such as "23 h 56 min after" or "right when". Says when and not why, because most problems that
 * start some time after a deploy have nothing to do with it.
 */
export const sinceDeploy = (ts: number, deploy: Pick<Deploy, 'ts'>) =>
  ts - deploy.ts < SAME_MOMENT ? 'right when' : `${duration(ts - deploy.ts)} after`

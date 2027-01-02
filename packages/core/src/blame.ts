import type { Deploy, StackFrame } from '@vittas/contracts'
import { wasChanged } from './changed-files'

/**
 * How much went well between the deploy before this one and this one, and from there until a problem was first seen.
 * In requests, or in ms where nobody counts them.
 */
export type Quiet = { before: number; after: number }

/**
 * Of the problems that have nothing to do with a deploy, at most this share may get one as their likely cause.
 * It holds for every rhythm of deploys, because each one only answers for a part of the time that the version before it ran.
 */
const MAX_CHANCE = 0.05
/** Enough to know how often a file changes, and not so many that it was another app */
const COMPARED_DEPLOYS = 50

/** How likely a problem that can start at any moment is to be first seen this soon after the deploy */
const chanceOfMoment = ({ before, after }: Quiet) => (before > 0 ? Math.min(1, after / before) : 1)

export const isSoonAfterDeploy = (quiet: Quiet) => chanceOfMoment(quiet) <= MAX_CHANCE

const ownFrames = (stack: StackFrame[]) => stack.filter((frame) => frame.inApp)

/** Whether the code that failed, or what called it, is in a file that this deploy changed */
export const changedCodeOf = (stack: StackFrame[], { filesChanged }: Pick<Deploy, 'filesChanged'>) =>
  ownFrames(stack).some(({ file }) => wasChanged(file, filesChanged))

/** How often a deploy changes some of this code anyway. Nearly always for a file that every request passes, such as `server.ts`. */
function chanceOfChange(stack: StackFrame[], earlier: Deploy[]) {
  const known = earlier.filter(({ filesChanged }) => filesChanged.length > 0).slice(0, COMPARED_DEPLOYS)
  const changed = known.filter((deploy) => changedCodeOf(stack, deploy))
  return (changed.length + 1) / (known.length + 1)
}

type Beginning = {
  quiet: Quiet
  stack: StackFrame[]
  /** The deploys of this service to this environment before the suspect, the latest first */
  earlier: Deploy[]
}

/** Whether chance is a poor explanation for an error that was first seen after this deploy */
export function isLikelyCause(deploy: Deploy, { quiet, stack, earlier }: Beginning) {
  const moment = chanceOfMoment(quiet)
  if (deploy.filesChanged.length === 0 || ownFrames(stack).length === 0) return moment <= MAX_CHANCE
  const change = changedCodeOf(stack, deploy) ? chanceOfChange(stack, earlier) : 1
  // A deploy can now look like the cause by its moment and by its files, so each of them gets half of the chance
  return moment * change <= MAX_CHANCE / 2
}

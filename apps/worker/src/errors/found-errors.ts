import type { ErrorImpact } from '@vittas/contracts'
import { isHarmless, worstImpact } from '@vittas/core'
import type { JobContext } from '../job'
import { joinIssues } from './join-issues'
import { findSameErrors } from './same-errors'
import {
  type ErrorGroup,
  errorGroups,
  foundItsRoute,
  type KnownFingerprint,
  knownFingerprints,
  type KnownIssue,
} from './stored-errors'

/** One error with everything that arrived about it, whichever fingerprint it had */
export type FoundError = {
  /** The one that its issue has, or will have */
  fingerprint: string
  issue: KnownIssue | undefined
  /** The latest first */
  groups: ErrorGroup[]
  latest: ErrorGroup
  first: ErrorGroup
}

type Stored = { groups: ErrorGroup[]; known: KnownFingerprint[] }

/**
 * A request that ended earlier can arrive later, and then it changes neither of the two times of its error.
 * After an issue came back, only what happened since then counts, which `worst_impact` doesn't tell apart.
 */
const didMoreHarm = ({ worst_impact: worst }: ErrorGroup, { impact, reopenedAt }: KnownIssue) =>
  reopenedAt === null &&
  worst !== 'unknown' &&
  !isHarmless(worst) &&
  worstImpact([worst, impact ?? worst]) !== impact

/** Something happened that the issue doesn't show yet */
const isNews = (group: ErrorGroup, issue: KnownIssue | undefined) =>
  !issue ||
  group.last_seen > issue.lastSeenAt.getTime() ||
  group.first_seen < issue.firstSeenAt.getTime() ||
  didMoreHarm(group, issue) ||
  foundItsRoute(group, issue)

/** When the issue was resolved, if the error happened again after that */
export function resolvedBefore({ latest, issue }: FoundError) {
  const resolvedAt = issue?.resolvedAt?.getTime()
  return resolvedAt !== undefined && latest.last_seen > resolvedAt ? resolvedAt : null
}

/** The app handled it until now, and from now on requests fail because of it. Not before that is known. */
export const beginsToHarm = ({ issue }: FoundError, impact: ErrorImpact) =>
  issue !== undefined && isHarmless(issue.impact) && impact !== 'unknown' && !isHarmless(impact)

/** What is stored about the errors of each project that has news. Leave out the project to look at all of them. */
export async function findNews({ postgres, clickhouse }: JobContext, projectId?: string) {
  const [groups, known] = await Promise.all([
    errorGroups(clickhouse, projectId),
    knownFingerprints(postgres, projectId),
  ])
  const groupsOf = Map.groupBy(groups, (group) => group.project_id)
  const knownIn = Map.groupBy(known, (row) => row.projectId)
  const news = new Map<string, Stored>()
  for (const [id, groups] of groupsOf) {
    const known = knownIn.get(id) ?? []
    const issueOf = new Map(known.map(({ fingerprint, issue }) => [fingerprint, issue]))
    if (groups.some((group) => isNews(group, issueOf.get(group.fingerprint)))) news.set(id, { groups, known })
  }
  return news
}

/** Makes one issue of those that turned out to be the same error. Returns the issue of each fingerprint. */
async function joinedIssues(
  { postgres }: JobContext,
  projectId: string,
  sets: string[][],
  known: KnownFingerprint[],
) {
  const issueOf = new Map(known.map(({ fingerprint, issue }) => [fingerprint, issue]))
  const apart = sets
    .map((same) => [...new Set(same.flatMap((fingerprint) => issueOf.get(fingerprint)?.id ?? []))])
    .filter((ids) => ids.length > 1)
  if (apart.length === 0) return issueOf
  for (const ids of apart) await joinIssues(postgres, ids)
  const joined = await knownFingerprints(postgres, projectId)
  return new Map(joined.map(({ fingerprint, issue }) => [fingerprint, issue]))
}

/** The errors of a project, those of them with news, and what was read to tell them apart */
export async function errorsIn(context: JobContext, projectId: string, { groups, known }: Stored) {
  const { sets, readings } = await findSameErrors(context, projectId, { groups, known })
  const issueOf = await joinedIssues(context, projectId, sets, known)
  const groupOf = new Map(groups.map((group) => [group.fingerprint, group]))
  const errors = sets.flatMap((same): FoundError[] => {
    const own = same
      .flatMap((fingerprint) => groupOf.get(fingerprint) ?? [])
      .sort((a, b) => b.last_seen - a.last_seen)
    const [latest] = own
    // The data of an error that did not happen for a long time has expired
    if (!latest) return []
    const first = own.reduce((a, b) => (b.first_seen < a.first_seen ? b : a))
    const issue = same.map((fingerprint) => issueOf.get(fingerprint)).find(Boolean)
    return [{ fingerprint: issue?.fingerprint ?? first.fingerprint, issue, groups: own, latest, first }]
  })
  const news = errors.filter((error) =>
    error.groups.some((group) => isNews(group, issueOf.get(group.fingerprint))),
  )
  return { errors, news, readings }
}

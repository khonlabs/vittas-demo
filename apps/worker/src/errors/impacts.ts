import { type ClickHouse, instant, isOneOf, rawAs } from '@vittas/clickhouse'
import type { ErrorImpact } from '@vittas/contracts'
import { isHarmless, worstImpact } from '@vittas/core'
import type { JobContext } from '../job'
import { type FoundError, resolvedBefore } from './found-errors'

const DAY = 24 * 60 * 60_000

const occurrencesOf = ({ query }: ClickHouse, projectId: string, { groups }: FoundError, since: number) =>
  query
    .table('exceptions')
    .where('project_id', 'eq', projectId)
    .where(isOneOf(groups.map(({ fingerprint }) => fingerprint)))
    .where('time', 'gte', instant(since))

/** The worst that an error did since a moment */
async function worstSince(clickhouse: ClickHouse, projectId: string, error: FoundError, since: number) {
  const [row] = await occurrencesOf(clickhouse, projectId, error, since)
    .select([rawAs<ErrorImpact, 'worst'>('max(impact)', 'worst')])
    .execute()
  return row!.worst
}

/**
 * A part of a trace that arrived alone doesn't say what was around an error. The request can have arrived before or after it,
 * and when it was fine the app handled the error. Without any proof it counts as one that did harm.
 */
async function wereAllHandled(clickhouse: ClickHouse, projectId: string, error: FoundError, since: number) {
  const unknown = () => occurrencesOf(clickhouse, projectId, error, since).where('impact', 'eq', 'unknown')
  const { service } = error.latest.latest_occurrence
  const fine = clickhouse.query
    .table('requests')
    .withCTE('hit', unknown().select(['trace_id']))
    .select(['trace_id'])
    .where('project_id', 'eq', projectId)
    // A long request can start well before its error
    .where('start_time', 'gte', instant(since - DAY))
    .where('service', 'eq', service)
    .where((is) => is.raw('trace_id IN (SELECT trace_id FROM hit)'))
    .groupBy('trace_id')
    .having('countIf(failed) = 0')
  const [row] = await unknown()
    .withCTE('fine', fine)
    .select([rawAs<number, 'unproven'>('countIf(trace_id NOT IN (SELECT trace_id FROM fine))', 'unproven')])
    .execute()
  return row!.unproven === 0
}

/**
 * The worst that an error did. Of one that came back, only what it did from then on counts, so one that the app handles
 * since it was resolved is not one that fails requests.
 */
export async function impactOf(
  { clickhouse }: Pick<JobContext, 'clickhouse'>,
  projectId: string,
  error: FoundError,
): Promise<ErrorImpact> {
  const { issue, groups, latest } = error
  const resolvedAt = resolvedBefore(error)
  const since = resolvedAt ?? issue?.reopenedAt?.getTime()
  const worst =
    since === undefined
      ? worstImpact(groups.map(({ worst_impact }) => worst_impact))
      : await worstSince(clickhouse, projectId, error, since)
  // What it did before never gets better, so there is nothing to prove
  const isKnownToHarm = resolvedAt === null && issue?.impact && !isHarmless(issue.impact)
  if (worst !== 'unknown' || isKnownToHarm) return worst
  return (await wereAllHandled(clickhouse, projectId, error, since ?? latest.last_seen - DAY))
    ? 'handled'
    : 'unknown'
}

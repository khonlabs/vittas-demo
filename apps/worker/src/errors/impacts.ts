import { type ClickHouse, instant, isOneOf, rawAs } from '@vittas/clickhouse'
import type { ErrorImpact } from '@vittas/contracts'
import { worstImpact } from '@vittas/core'
import type { JobContext } from '../job'
import { type FoundError, resolvedBefore } from './found-errors'

/** The worst that is known of what an error did since a moment. Unknown as long as nothing is. */
async function worstSince(
  { query }: ClickHouse,
  projectId: string,
  { groups }: FoundError,
  since: number,
): Promise<ErrorImpact> {
  const isKnown = `impact != 'unknown'`
  const [row] = await query
    .table('exceptions')
    .where('project_id', 'eq', projectId)
    .where(isOneOf(groups.map(({ fingerprint }) => fingerprint)))
    .where('time', 'gte', instant(since))
    .select([
      rawAs<ErrorImpact, 'worst'>(
        `if(countIf(${isKnown}) = 0, 'unknown', maxIf(impact, ${isKnown}))`,
        'worst',
      ),
    ])
    .execute()
  return row!.worst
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
  const { issue, groups } = error
  const since = resolvedBefore(error) ?? issue?.reopenedAt?.getTime()
  const worst = worstImpact(groups.map(({ worst_impact }) => worst_impact))
  // Something of it is unknown, and the rest may say what it does
  return since === undefined && worst !== 'unknown'
    ? worst
    : worstSince(clickhouse, projectId, error, since ?? 0)
}

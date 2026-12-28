import type { UsageDay } from '@vittas/core'
import type { ClickHouse } from './client'
import { longList, rawAs } from './expressions'

export const storedRecords = rawAs<number, 'total_records'>('sum(records)', 'total_records')
export const storedBytes = rawAs<number, 'total_bytes'>('sum(bytes)', 'total_bytes')

/** What these projects stored on every day since the first one. The web app and the worker both start from this, so a message and the page never disagree. */
export async function usageByDay({ query }: ClickHouse, projectIds: string[]): Promise<UsageDay[]> {
  if (projectIds.length === 0) return []
  const rows = await query
    .table('usage_1d')
    .select(['day', storedRecords, storedBytes])
    .where(longList('project_id', 'in', projectIds))
    .groupBy('day')
    .orderBy('day')
    .execute()
  return rows.map((row) => ({ day: row.day, records: row.total_records, bytes: row.total_bytes }))
}

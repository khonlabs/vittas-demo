import type { SeenVersion } from '@vittas/core'
import type { ClickHouse } from './client'
import { epochMs } from './expressions'

/** Every version that sent a request, of one project or of all. One row per version, so it stays small. */
export async function seenVersions(
  { query }: ClickHouse,
  projectId?: string,
): Promise<(SeenVersion & { projectId: string })[]> {
  let versions = query
    .table('service_versions')
    .final()
    .select([
      'project_id',
      'service',
      'environment',
      'service_version',
      epochMs('first_seen', 'first_ms'),
      epochMs('last_seen', 'last_ms'),
    ])
  if (projectId) versions = versions.where('project_id', 'eq', projectId)
  return (await versions.execute()).map((row) => ({
    projectId: row.project_id,
    service: row.service,
    environment: row.environment,
    version: row.service_version,
    firstSeen: row.first_ms,
    lastSeen: row.last_ms,
  }))
}

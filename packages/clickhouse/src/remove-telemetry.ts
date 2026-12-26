import type { ClickHouse } from './client'

/** Apps can send any of these alone. They are deleted last, so an interrupted run finds the same projects again. */
const SOURCES = ['service_versions', 'logs', 'metric_points'] as const
const TABLES = ['spans', 'requests', 'exceptions', 'request_stats_1m', 'error_groups', ...SOURCES] as const

/** Every project that has data, whether or not the project still exists */
export async function projectsWithTelemetry({ query }: ClickHouse) {
  const found = await Promise.all(
    SOURCES.map((table) => query.table(table).select(['project_id']).groupBy('project_id').execute()),
  )
  return [...new Set(found.flat().map((row) => row.project_id))]
}

/** Deletes all telemetry of a project, after the project was deleted or before preparing new sample data */
export async function removeTelemetry({ client }: ClickHouse, projectIds: string[]) {
  if (projectIds.length === 0) return
  for (const table of TABLES)
    await client.command({
      query: `DELETE FROM ${table} WHERE project_id IN {projectIds: Array(UUID)}`,
      query_params: { projectIds },
    })
}

import type { ClickHouse } from './client'
import type { IntrospectedSchema } from './schema.generated'

/** Every table with data of projects. `usage_1d` is last because it tells which projects still have data, so an interrupted run can continue. */
export const TELEMETRY_TABLES = [
  'spans',
  'requests',
  'exceptions',
  'logs',
  'metric_points',
  'request_stats_1m',
  'error_groups',
  'service_versions',
  'usage_1d',
] as const satisfies (keyof IntrospectedSchema)[]

/** Deletes all telemetry of a project, after the project was deleted or before preparing new sample data */
export async function removeTelemetry({ client }: ClickHouse, projectIds: string[]) {
  if (projectIds.length === 0) return
  for (const table of TELEMETRY_TABLES)
    await client.command({
      query: `DELETE FROM ${table} WHERE project_id IN {projectIds: Array(UUID)}`,
      query_params: { projectIds },
    })
}

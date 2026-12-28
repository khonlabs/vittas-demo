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

/** Deletes the telemetry of every project that is not in `kept` */
export async function removeOtherTelemetry({ client }: ClickHouse, kept: string[]) {
  const isOther = 'project_id NOT IN {kept: Array(UUID)}'
  for (const table of TELEMETRY_TABLES) {
    const query_params = { kept }
    const found = await client.query({
      query: `SELECT 1 FROM ${table} WHERE ${isOther} LIMIT 1`,
      query_params,
      format: 'JSONEachRow',
    })
    // Deleting rows writes to the table even when there is nothing to delete
    if ((await found.json()).length > 0)
      await client.command({ query: `DELETE FROM ${table} WHERE ${isOther}`, query_params })
  }
}

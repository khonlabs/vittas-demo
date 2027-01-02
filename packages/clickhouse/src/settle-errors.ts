import type { ErrorImpact } from '@vittas/contracts'
import type { ClickHouse } from './client'

/** What errors turned out to belong to and to have done, after they were stored without it */
export type ErrorOutcome = {
  route: { route_id: string; method: string; route: string }
  impact: ErrorImpact
  traceIds: string[]
  spanIds: string[]
}

const THESE =
  'project_id = {projectId: UUID} AND trace_id IN {traceIds: Array(String)} AND span_id IN {spanIds: Array(String)}'

/**
 * Stores what an error did and where, which only the end of its request could tell. `error_groups` knows its latest
 * occurrence, and the same one with a route comes after the one without. It is told first, so doing this again after it
 * stopped halfway ends the same.
 */
export async function settleErrors(
  { client }: ClickHouse,
  projectId: string,
  { route, impact, traceIds, spanIds }: ErrorOutcome,
) {
  const query_params = { projectId, traceIds, spanIds, impact, ...route }
  await client.command({
    query: `
      INSERT INTO error_groups (project_id, fingerprint, first, latest, impact)
      SELECT
        project_id,
        fingerprint,
        min((time, environment, service_version)),
        max((time, trace_id, environment, service_version, service, {route_id: String}, {method: String}, {route: String}, layer, native, span_name, type, message)),
        {impact: String}
      FROM exceptions
      WHERE ${THESE}
      GROUP BY project_id, fingerprint`,
    query_params,
  })
  await client.command({
    query: `
      ALTER TABLE exceptions
      UPDATE route_id = {route_id: String}, method = {method: String}, route = {route: String}, impact = {impact: String}
      WHERE ${THESE}`,
    query_params,
    clickhouse_settings: { mutations_sync: '1' },
  })
}

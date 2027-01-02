import { type ClickHouse, compiled, param } from '@vittas/clickhouse'
import type { ScopeQuery, ServiceMap } from '@vittas/contracts'
import { windowOf } from '@vittas/core'

/** Requests to one route take the same few paths, so a handful of traces shows them all without reading every span. */
const TRACES_PER_ROUTE = 20
type Dependency = { service: string; caller: string; system: string }

/** Which services call each other and which data stores they use, from the traces that were kept in this period. */
export async function serviceMapOf(
  { query }: ClickHouse,
  projectId: string,
  { range, environment = '' }: Pick<ScopeQuery, 'range' | 'environment'>,
): Promise<ServiceMap> {
  const { from, to } = windowOf(range)
  const found = await query.query<Dependency>(compiled`
    -- A single value, because ClickHouse works that out once. It would read all requests again for each use of a table.
    WITH (
      SELECT (groupArray(trace_id), groupUniqArrayArray([day - 1, day, day + 1]))
      FROM (
        SELECT trace_id, toDate(start_time) AS day
        FROM requests
        WHERE project_id = ${param('UUID', projectId)}
          AND start_time >= fromUnixTimestamp64Milli(${param('Int64', from)})
          AND start_time < fromUnixTimestamp64Milli(${param('Int64', to)})
          AND (${environment} = '' OR environment = ${environment})
          AND sampled
        ORDER BY start_time DESC
        LIMIT ${param('UInt32', TRACES_PER_ROUTE)} BY route_id
      )
    ) AS picked,
    -- Spans are stored by day, and the picked traces are mostly from the last one. Their other steps can be in the days next to it.
    kept AS (
      SELECT trace_id, span_id, parent_span_id, service, attributes['db.system.name'] AS system
      FROM spans
      WHERE project_id = ${param('UUID', projectId)}
        AND toDate(start_time) IN (SELECT arrayJoin(picked.2))
        AND trace_id IN (SELECT arrayJoin(picked.1))
    )
    SELECT DISTINCT
      child.service AS service,
      if(parent.service = child.service, '', parent.service) AS caller,
      child.system AS system
    FROM kept AS child
    LEFT JOIN kept AS parent ON parent.trace_id = child.trace_id AND parent.span_id = child.parent_span_id
    WHERE caller != '' OR system != ''
    ORDER BY service, caller, system
  `)
  return {
    calls: found.filter(({ caller }) => caller).map(({ service, caller }) => ({ from: caller, to: service })),
    stores: found.filter(({ system }) => system).map(({ service, system }) => ({ service, system })),
  }
}

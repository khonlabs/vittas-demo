import { type ClickHouse, compiled, param } from '@vittas/clickhouse'
import type { ScopeQuery, ServiceMap } from '@vittas/contracts'
import { windowOf } from '@vittas/core'

/** Requests to one route take the same few paths, so a handful of traces shows them all without reading every span. */
const TRACES_PER_ROUTE = 20
/** The other steps of a trace can begin before or after the range. Spans are stored by day, and days further away are not opened. */
const AROUND_MS = 24 * 60 * 60_000

type Dependency = { service: string; caller: string; system: string }

/** Which services call each other and which data stores they use, from the traces that were kept in this period. */
export async function serviceMapOf(
  { query }: ClickHouse,
  projectId: string,
  { range, environment = '' }: Pick<ScopeQuery, 'range' | 'environment'>,
): Promise<ServiceMap> {
  const { from, to } = windowOf(range)
  const found = await query.query<Dependency>(compiled`
    WITH kept AS (
      SELECT trace_id, span_id, parent_span_id, service, attributes['db.system.name'] AS system
      FROM spans
      WHERE project_id = ${param('UUID', projectId)}
        AND start_time >= fromUnixTimestamp64Milli(${param('Int64', from - AROUND_MS)})
        AND start_time < fromUnixTimestamp64Milli(${param('Int64', to + AROUND_MS)})
        AND trace_id IN (
          SELECT trace_id
          FROM requests
          WHERE project_id = ${param('UUID', projectId)}
            AND start_time >= fromUnixTimestamp64Milli(${param('Int64', from)})
            AND start_time < fromUnixTimestamp64Milli(${param('Int64', to)})
            AND (${environment} = '' OR environment = ${environment})
            AND sampled
          ORDER BY start_time DESC
          LIMIT ${param('UInt32', TRACES_PER_ROUTE)} BY route_id
        )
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

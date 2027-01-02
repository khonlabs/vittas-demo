import { type ClickHouse, compiled, param } from '@vittas/clickhouse'
import type { SamplingPolicy, SamplingResult } from '@vittas/contracts'

/** Long enough for a full day, because traffic changes through the day. */
const PREVIEW_MS = 24 * 60 * 60_000

/**
 * What a policy does to the traces that really happened, with the same logic as `decideSampling` in packages/core.
 * This works because `requests` and `exceptions` have everything, also of the traces that the old policy did not keep.
 */
export async function previewSampling(
  { query }: ClickHouse,
  projectId: string,
  { keepErrors, slowMs, baselinePercent }: SamplingPolicy,
  now = Date.now(),
): Promise<SamplingResult> {
  const since = param('Int64', now - PREVIEW_MS)
  const [result] = await query.query<SamplingResult>(compiled`
    SELECT
      count() AS total,
      countIf(reason = 'error') AS errors,
      countIf(reason = 'slow') AS slow,
      countIf(reason = 'baseline') AS baseline,
      countIf(reason = '') AS dropped,
      countIf(any_failed) AS errorsTotal,
      countIf(any_failed AND reason = '') AS errorsLost
    FROM (
      SELECT
        max(failed) OR trace_id IN (
          SELECT trace_id
          FROM exceptions
          WHERE project_id = ${param('UUID', projectId)}
            AND time >= fromUnixTimestamp64Milli(${since})
            AND impact = 'uncaught'
        ) AS any_failed,
        multiIf(
          any_failed AND ${param('Bool', keepErrors)}, 'error',
          max(duration_ms) > ${param('Float64', slowMs)}, 'slow',
          xxHash64(trace_id) % 10000 / 100 < ${param('Float64', baselinePercent)}, 'baseline',
          ''
        ) AS reason
      FROM requests
      WHERE project_id = ${param('UUID', projectId)}
        AND start_time >= fromUnixTimestamp64Milli(${since})
      GROUP BY trace_id
    )
  `)
  return result!
}

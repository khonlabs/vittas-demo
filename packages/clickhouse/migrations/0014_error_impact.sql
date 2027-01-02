-- What an error did to the work it happened in, which says more than whether it was caught. See ErrorImpactSchema in packages/contracts.
-- Nobody kept what older errors did, and only whether nothing caught them. The first statement matters when this runs a second time.
ALTER TABLE exceptions ADD COLUMN IF NOT EXISTS uncaught Bool;
ALTER TABLE exceptions ADD COLUMN IF NOT EXISTS impact Enum8('background' = 1, 'handled' = 2, 'unknown' = 3, 'failed' = 4, 'uncaught' = 5) DEFAULT 'unknown';
ALTER TABLE exceptions UPDATE impact = 'uncaught' WHERE uncaught SETTINGS mutations_sync = 2;
-- A column can't be dropped as long as a view reads it, and this one reads them all
ALTER TABLE usage_1d_exceptions_mv MODIFY QUERY
SELECT
    project_id,
    toDate(now('UTC')) AS day,
    'error' AS kind,
    service,
    route_id,
    method,
    route,
    count() AS records,
    sum(byteSize(* EXCEPT (uncaught))) AS bytes
FROM exceptions
GROUP BY ALL;
ALTER TABLE exceptions DROP COLUMN IF EXISTS uncaught;
ALTER TABLE usage_1d_exceptions_mv MODIFY QUERY
SELECT
    project_id,
    toDate(now('UTC')) AS day,
    'error' AS kind,
    service,
    route_id,
    method,
    route,
    count() AS records,
    sum(byteSize(*)) AS bytes
FROM exceptions
GROUP BY ALL;

-- The worst that an error did so far
ALTER TABLE error_groups ADD COLUMN IF NOT EXISTS impact SimpleAggregateFunction(max, Enum8('background' = 1, 'handled' = 2, 'unknown' = 3, 'failed' = 4, 'uncaught' = 5)) DEFAULT 'unknown';
ALTER TABLE error_groups_mv MODIFY QUERY
SELECT
    project_id,
    fingerprint,
    min((time, environment, service_version)) AS first,
    max((time, trace_id, environment, service_version, service, route_id, method, route, layer, native, span_name, type, message)) AS latest,
    max(e.impact) AS impact
FROM exceptions AS e
GROUP BY project_id, fingerprint;

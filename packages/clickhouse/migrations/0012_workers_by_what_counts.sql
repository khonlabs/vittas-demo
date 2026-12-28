-- A service that runs jobs and also answers a health check is still a worker, and only the settings of a project say what a health check is.
-- So this is worked out from usage_1d when reading, and not stored here.
ALTER TABLE service_versions_mv MODIFY QUERY
SELECT
    project_id,
    service,
    environment,
    service_version,
    anyLast(r.framework) AS framework,
    min(start_time) AS first_seen,
    max(start_time) AS last_seen
FROM requests AS r
GROUP BY project_id, service, environment, service_version;
ALTER TABLE service_versions DROP COLUMN IF EXISTS is_worker;

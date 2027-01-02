-- Durations and layers were added up here too, but pages and alerts read them from `requests`, so nothing is different between the two.
-- A column can't be dropped while the view fills it. The view changes in place, because the receiver goes on storing meanwhile, and
-- what arrives while there is no view would be counted nowhere.
ALTER TABLE request_stats_1m_mv MODIFY QUERY
SELECT
    project_id,
    route_id,
    toStartOfMinute(start_time) AS minute,
    service,
    service_version,
    environment,
    framework,
    method,
    route,
    is_root,
    count() AS requests,
    countIf(failed) AS failures
FROM requests
GROUP BY ALL;
ALTER TABLE request_stats_1m DROP COLUMN IF EXISTS duration, DROP COLUMN IF EXISTS layers;

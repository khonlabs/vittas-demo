-- The request each span worked for, so everything a route stores can be added up
ALTER TABLE spans
    ADD COLUMN IF NOT EXISTS route_id LowCardinality(String),
    ADD COLUMN IF NOT EXISTS method LowCardinality(String),
    ADD COLUMN IF NOT EXISTS route LowCardinality(String);

-- What was stored on each day in UTC, kept after the data itself has expired. Every table of telemetry adds to it with a view of its own.
-- A row counts on the day it arrives and not on the day it happened, so a day that is over never changes.
-- `bytes` is the size before compression, so it does not depend on what else is in the database.
-- The route is empty for data that belongs to no request.
CREATE TABLE IF NOT EXISTS usage_1d
(
    project_id UUID,
    day Date,
    kind LowCardinality(String),
    service LowCardinality(String),
    route_id LowCardinality(String),
    method LowCardinality(String),
    route LowCardinality(String),
    records UInt64,
    bytes UInt64
)
ENGINE = SummingMergeTree
ORDER BY (project_id, day, kind, service, route_id, method, route)
SETTINGS non_replicated_deduplication_window = 1000;

CREATE MATERIALIZED VIEW IF NOT EXISTS usage_1d_requests_mv TO usage_1d AS
SELECT
    project_id,
    toDate(now('UTC')) AS day,
    if(method = 'JOB', 'job', 'request') AS kind,
    service,
    route_id,
    method,
    route,
    count() AS records,
    sum(byteSize(*)) AS bytes
FROM requests
GROUP BY ALL;

CREATE MATERIALIZED VIEW IF NOT EXISTS usage_1d_spans_mv TO usage_1d AS
SELECT
    project_id,
    toDate(now('UTC')) AS day,
    'span' AS kind,
    service,
    route_id,
    method,
    route,
    count() AS records,
    sum(byteSize(*)) AS bytes
FROM spans
GROUP BY ALL;

CREATE MATERIALIZED VIEW IF NOT EXISTS usage_1d_exceptions_mv TO usage_1d AS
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

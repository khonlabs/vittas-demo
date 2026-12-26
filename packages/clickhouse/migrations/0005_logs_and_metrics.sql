-- One row per line in the log of an app. Every one is kept, even when sampling drops the trace it belongs to.
CREATE TABLE IF NOT EXISTS logs
(
    project_id UUID,
    time DateTime64(6, 'UTC') CODEC(Delta, ZSTD(1)),
    level Enum8('trace' = 1, 'debug' = 2, 'info' = 3, 'warn' = 4, 'error' = 5, 'fatal' = 6),
    service LowCardinality(String),
    service_version LowCardinality(String),
    environment LowCardinality(String),
    logger LowCardinality(String),
    trace_id String CODEC(ZSTD(1)),
    span_id String CODEC(ZSTD(1)),
    message String CODEC(ZSTD(1)),
    attributes Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    INDEX idx_trace_id trace_id TYPE bloom_filter(0.001) GRANULARITY 1
)
ENGINE = MergeTree
PARTITION BY toDate(time)
ORDER BY (project_id, time)
SETTINGS ttl_only_drop_parts = 1, non_replicated_deduplication_window = 1000;

-- One row per data point of a metric. Points of the same series follow each other, because a counter only means something next to its previous point.
CREATE TABLE IF NOT EXISTS metric_points
(
    project_id UUID,
    metric LowCardinality(String),
    description LowCardinality(String),
    unit LowCardinality(String),
    kind Enum8('gauge' = 1, 'counter' = 2, 'histogram' = 3),
    cumulative Bool,
    service LowCardinality(String),
    service_version LowCardinality(String),
    environment LowCardinality(String),
    instance LowCardinality(String),
    attributes Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    -- Whatever counts on its own: one process with one set of attributes, since the moment it started counting
    series UInt64 MATERIALIZED cityHash64(service, service_version, environment, instance, attributes, start_time) CODEC(ZSTD(1)),
    start_time DateTime64(3, 'UTC') CODEC(Delta, ZSTD(1)),
    time DateTime64(3, 'UTC') CODEC(Delta, ZSTD(1)),
    value Float64 CODEC(Gorilla, ZSTD(1)),
    count UInt64 CODEC(Delta, ZSTD(1)),
    sum Float64 CODEC(Gorilla, ZSTD(1)),
    -- How many measurements fell in each bucket, by its upper bound. Text, because map functions refuse decimal keys.
    buckets Map(LowCardinality(String), UInt64) CODEC(ZSTD(1))
)
ENGINE = MergeTree
PARTITION BY toDate(time)
ORDER BY (project_id, metric, series, time)
SETTINGS ttl_only_drop_parts = 1, non_replicated_deduplication_window = 1000;

-- Both count as usage like everything else, see 0004_usage.sql. A log of a request has no route, because it arrives before the request is complete.
CREATE MATERIALIZED VIEW IF NOT EXISTS usage_1d_logs_mv TO usage_1d AS
SELECT
    project_id,
    toDate(now('UTC')) AS day,
    'log' AS kind,
    service,
    '' AS route_id,
    '' AS method,
    '' AS route,
    count() AS records,
    sum(byteSize(*)) AS bytes
FROM logs
GROUP BY ALL;

CREATE MATERIALIZED VIEW IF NOT EXISTS usage_1d_metric_points_mv TO usage_1d AS
SELECT
    project_id,
    toDate(now('UTC')) AS day,
    'metric' AS kind,
    service,
    '' AS route_id,
    '' AS method,
    '' AS route,
    count() AS records,
    sum(byteSize(*)) AS bytes
FROM metric_points
GROUP BY ALL;

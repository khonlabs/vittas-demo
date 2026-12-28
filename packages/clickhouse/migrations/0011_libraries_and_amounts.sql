-- Two libraries in one process can use the same name for a metric, and each of them counts on its own.
-- An amount is made of parts that are added up, such as the open connections of each pool, and a gauge is not.
-- Points from before have no library, so each series starts once more after this.
ALTER TABLE metric_points
    MODIFY COLUMN kind Enum8('gauge' = 1, 'counter' = 2, 'histogram' = 3, 'amount' = 4),
    ADD COLUMN IF NOT EXISTS scope LowCardinality(String) AFTER instance,
    MODIFY COLUMN series UInt64 MATERIALIZED cityHash64(service, service_version, environment, instance, scope, attributes, start_time);

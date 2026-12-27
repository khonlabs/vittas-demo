-- When a row came back from an export, and 1970 for a row that an app sent. Retention counts from it, or an import would delete old data at once.
-- MATERIALIZED keeps it out of `SELECT *`, so usage and exports leave it out too.
ALTER TABLE requests ADD COLUMN IF NOT EXISTS imported_at DateTime('UTC') MATERIALIZED toDateTime(0, 'UTC') CODEC(ZSTD(1));
ALTER TABLE spans ADD COLUMN IF NOT EXISTS imported_at DateTime('UTC') MATERIALIZED toDateTime(0, 'UTC') CODEC(ZSTD(1));
ALTER TABLE exceptions ADD COLUMN IF NOT EXISTS imported_at DateTime('UTC') MATERIALIZED toDateTime(0, 'UTC') CODEC(ZSTD(1));
ALTER TABLE logs ADD COLUMN IF NOT EXISTS imported_at DateTime('UTC') MATERIALIZED toDateTime(0, 'UTC') CODEC(ZSTD(1));
ALTER TABLE metric_points ADD COLUMN IF NOT EXISTS imported_at DateTime('UTC') MATERIALIZED toDateTime(0, 'UTC') CODEC(ZSTD(1));
ALTER TABLE request_stats_1m ADD COLUMN IF NOT EXISTS imported_at SimpleAggregateFunction(max, DateTime('UTC')) MATERIALIZED toDateTime(0, 'UTC') CODEC(ZSTD(1));
ALTER TABLE error_groups ADD COLUMN IF NOT EXISTS imported_at SimpleAggregateFunction(max, DateTime('UTC')) MATERIALIZED toDateTime(0, 'UTC') CODEC(ZSTD(1));

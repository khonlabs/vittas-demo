-- Which process an error happened in, and whether it ended that process. Empty and 0 when the app does not say.
ALTER TABLE exceptions
    ADD COLUMN IF NOT EXISTS host LowCardinality(String),
    ADD COLUMN IF NOT EXISTS runtime LowCardinality(String),
    ADD COLUMN IF NOT EXISTS uptime_ms Float64 CODEC(ZSTD(1)),
    ADD COLUMN IF NOT EXISTS uncaught Bool;

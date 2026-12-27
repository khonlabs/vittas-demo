-- Which process handled a request, named the same as in metric_points. Empty when the app does not say.
ALTER TABLE requests
    ADD COLUMN IF NOT EXISTS instance LowCardinality(String);

-- Single measurements that a point of a metric was made of, with the request that caused each one.
ALTER TABLE metric_points
    ADD COLUMN IF NOT EXISTS `exemplars.time` Array(DateTime64(3, 'UTC')) CODEC(ZSTD(1)),
    ADD COLUMN IF NOT EXISTS `exemplars.value` Array(Float64) CODEC(ZSTD(1)),
    ADD COLUMN IF NOT EXISTS `exemplars.trace_id` Array(String) CODEC(ZSTD(1)),
    ADD COLUMN IF NOT EXISTS `exemplars.span_id` Array(String) CODEC(ZSTD(1)),
    ADD INDEX IF NOT EXISTS idx_exemplar_trace_id `exemplars.trace_id` TYPE bloom_filter(0.001) GRANULARITY 1;

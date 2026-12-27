-- The worker deletes old data now, by age and by size. A TTL can't know the size, and a shorter one does not reach data that is already stored.
-- Versions before this one set a TTL while migrating. Removing it fails on a table without one, so each table gets one that deletes nothing first.
ALTER TABLE requests MODIFY TTL toDateTime(start_time) + INTERVAL 10 YEAR SETTINGS materialize_ttl_after_modify = 0;
ALTER TABLE requests REMOVE TTL;
ALTER TABLE spans MODIFY TTL toDateTime(start_time) + INTERVAL 10 YEAR SETTINGS materialize_ttl_after_modify = 0;
ALTER TABLE spans REMOVE TTL;
ALTER TABLE exceptions MODIFY TTL toDateTime(time) + INTERVAL 10 YEAR SETTINGS materialize_ttl_after_modify = 0;
ALTER TABLE exceptions REMOVE TTL;
ALTER TABLE logs MODIFY TTL toDateTime(time) + INTERVAL 10 YEAR SETTINGS materialize_ttl_after_modify = 0;
ALTER TABLE logs REMOVE TTL;
ALTER TABLE metric_points MODIFY TTL toDateTime(time) + INTERVAL 10 YEAR SETTINGS materialize_ttl_after_modify = 0;
ALTER TABLE metric_points REMOVE TTL;
ALTER TABLE request_stats_1m MODIFY TTL toDateTime(minute) + INTERVAL 10 YEAR SETTINGS materialize_ttl_after_modify = 0;
ALTER TABLE request_stats_1m REMOVE TTL;
ALTER TABLE error_groups MODIFY TTL toDateTime(latest.time) + INTERVAL 10 YEAR SETTINGS materialize_ttl_after_modify = 0;
ALTER TABLE error_groups REMOVE TTL;

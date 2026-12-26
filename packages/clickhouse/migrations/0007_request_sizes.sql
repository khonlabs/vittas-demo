-- How big the body of a request and of its answer were. NULL when the app does not say, which is not the same as an empty body.
ALTER TABLE requests
    ADD COLUMN IF NOT EXISTS request_bytes Nullable(UInt64) CODEC(ZSTD(1)),
    ADD COLUMN IF NOT EXISTS response_bytes Nullable(UInt64) CODEC(ZSTD(1));

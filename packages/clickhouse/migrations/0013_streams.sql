-- An open-ended answer, such as server-sent events, can go on for hours after the caller has what they waited for.
-- So duration_ms is the time until the answer began, and this is the rest. NULL for an answer that ends by itself.
-- Streams from before keep their whole length as duration_ms, because nothing says when they began.
ALTER TABLE requests ADD COLUMN IF NOT EXISTS stream_ms Nullable(Float64) CODEC(ZSTD(1)) AFTER duration_ms;

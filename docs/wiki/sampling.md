# Tail-based sampling and the receiver

Vittas waits for a trace to finish, then decides whether to keep its steps. Request counts, latency and failure rates always count every request, whatever share of traces is kept.

## What is kept

Checked in order. The first match is saved as the reason in `sample_reason`.

| Order | Reason | Condition | Default |
| --- | --- | --- | --- |
| 1 | `error` | Any service in the trace failed | On |
| 2 | `slow` | Any request in the trace was slower than the limit, or hadn't finished when the receiver stopped waiting. A [stream](adapters.md#answers-that-stay-open) is as slow as its answer, however long it stays open | 500 ms |
| 3 | `baseline` | Picked by a hash of the trace ID, so the same trace always gets the same answer | 100% |

- Set per project on the Connect page, and in effect within 30 seconds. The page shows what the values being tried would have done over the last 24 hours
- The logic is in `decideSampling`, while the 24 hour preview is computed in ClickHouse. A change in one needs the same change in the other. An integration test compares them for every trace
- Traces that aren't kept still have all their rows in `requests` and `exceptions`
- [Logs and metrics](logs-and-metrics.md) are never sampled. They share the memory ceiling below

## Resilience

| What happens | What the receiver does |
| --- | --- |
| Spans of one trace arrive at different times | Waits by evidence of what is missing. See [ADR 0011](decisions/0011-wait-by-evidence.md) |
| A step arrives after its request was passed on | Treats it like the request, when the trace started with that request and everything it called or queued had arrived. Otherwise it can be of work that still runs, so it waits for that |
| An SDK sends the same batch twice | Gives the same answer and doesn't count twice |
| ClickHouse is down | Holds the data and writes it when ClickHouse is back. Nothing is lost or doubled, and the log says why every minute. See [ADR 0046](decisions/0046-refuse-data-instead-of-splitting-traces.md) |
| The machine loses its power | What ClickHouse confirmed is on the disk and stays. What the receiver still held is gone, which is about the last 3 to 8 seconds |
| The disk is full | ClickHouse refuses to store, so the same as when it is down. See [when the disk gets full](retention.md#when-the-disk-gets-full) |
| ClickHouse refuses one row | Finds it by writing halves of the batch, skips it and says so in the log |
| PostgreSQL is down | Keys that were used before keep working |
| Too much load, or the database is down for long | Reaches its ceiling and answers 503 with `retry-after: 1`, so the SDK sends again |
| An upload stalls while the process stops | Waits 5 seconds for it, then writes what it has |

## The memory ceiling

`INGEST_MEMORY_MB` limits what the receiver holds for all projects together: spans that wait for the rest of their trace, and rows that wait for ClickHouse. The receiver looks at it before it reads a request, and once more before it decompresses what it read.

- Rows wait as the JSON that will be sent, so their size is exact. The size of spans is estimated from their texts
- The process needs more than that. At the default of 256 MB it takes up to 480 MB while it waits for ClickHouse, and up to 830 MB under high load, because garbage comes on top
- No trace is passed on early to make room, because each part of it would count as a request of its own. So the ceiling also limits how many traces per second fit: each waits 3 to 8 seconds, which is about 3,000 per second with 256 MB and 1,300 with 64 MB
- Projects have no share of their own. When one sends far too much, all of them are asked to send again
- An SDK doesn't hold on forever, see [what each does](sdk-capabilities.md#sending-privacy-and-safety). When the ceiling is reached for longer than that, requests are missing in the numbers, so raise it when the log says that the backlog is full although ClickHouse works

## Load test results

Run with `bun run load-test` on 2026-12-28, on a 4 CPU, 16 GB machine that ran the sender, the receiver and the databases together. A simulated trace has 15 spans on average.

**The numbers don't change with sampling.** Four projects got the same traces. Services sent up to 5 seconds apart and 5% was sent twice. Meanwhile PostgreSQL was down for 35 seconds and ClickHouse for 15.

| Random sample (%) | Traces | Requests | Failed | p50 (ms) | p95 (ms) | Spans kept |
| --- | --- | --- | --- | --- | --- | --- |
| 100 | 2,000 | 3,666 | 59 | 36.457 | 297.974 | 30,552 (100%) |
| 25 | 2,000 | 3,666 | 59 | 36.457 | 297.974 | 7,495 (25%) |
| 5 | 2,000 | 3,666 | 59 | 36.457 | 297.974 | 1,771 (6%) |
| 0 | 2,000 | 3,666 | 59 | 36.457 | 297.974 | 488 (2%) |

**Memory has a ceiling.** Held data was limited to 64 MB, and the load was raised past what the receiver could take. The memory figure is for the whole process.

| Sent (traces/s) | Really received (traces/s) | Batches asked to send again | Peak memory (MB) |
| --- | --- | --- | --- |
| 400 | 405 | 0 | 131 |
| 1,600 | 1,336 | 137 | 252 |
| 6,400 | 1,245 | 21,994 | 286 |
| 12,800 | 1,236 | 99,001 | 311 |

The sender never gives up, so all 169,600 traces were counted once in the end.

**Services that send apart don't change the numbers either.** The services of a trace sent up to 5 seconds apart, with the default of 256 MB.

| Sent (traces/s) | Counted as the start of a trace | Batches asked to send again | Peak memory (MB) |
| --- | --- | --- | --- |
| 2,000 | 40,000 of 40,000 | 0 | 447 |
| 2,500 | 50,000 of 50,000 | 0 | 518 |
| 3,000 | 60,000 of 60,000 | 0 | 712 |
| 4,000 | 82,140 of 80,000 | 13,277 | 810 |

At 4,000 the ceiling was reached. Then the called service can get in while its caller is refused for too long, and counts as a start.

**ClickHouse can be away.** With the default of 256 MB:

| Load (traces/s) | ClickHouse down for | Sent | Counted | Peak memory (MB) |
| --- | --- | --- | --- | --- |
| 300 | 150 s | 51,000 | 51,000 | 477 while it was down, 702 when it came back |
| 1,600 | 20 s | 64,000 | 64,000 | 830 |

- With 64 MB and 1,800 traces per second for a minute, peak memory stayed between 301 and 362 MB, without rising over time
- The preview on the settings page takes 0.6 seconds with 5 million requests in 24 hours

The last two tables and the minute of overload were measured with the sender of the load test, but aren't part of it. The received rate includes waiting to send again, and the sender used the same CPUs. [Evaluation](evaluation.md) measures how much one receiver takes on a CPU of its own.

## Limits

- The preview looks at requests that are already saved, so it doesn't count traces kept because they hadn't finished when the receiver stopped waiting as "slow"
- If a caller keeps working for more than 8 seconds after the service it called has answered, that service is also counted as the start of a trace. The same happens when the ceiling is reached and only the caller's part is refused for that long
- A step that arrives after its request waits 60 seconds and is kept as slow, when the request had called something that sends no traces, was called by something like that, such as a browser, or queued a job that hasn't arrived
- The time by layer of a request leaves out requests that are more than 30 levels below it
- A request that runs for more than 60 seconds is cut into parts, so its time by layer misses the first part
- A stream that stays open for more than 60 seconds is always kept as one that hadn't finished, when a step of it ended before that
- If `ingest` is stopped while ClickHouse is down, the data held in memory is lost

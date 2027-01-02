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
| A request runs for more than 60 seconds | Passes on what has ended by then, and remembers where the time of those steps went until the request itself is there. A call or an answer of the last 8 seconds stays for up to 8 seconds more, because its other side can still be on its way |
| A request arrives after others of its trace were passed on | Counts it as the start of something, unless one of their steps called it. A page or a partner can send many requests in one trace |
| An SDK sends the same batch twice | Gives the same answer and doesn't count twice |
| ClickHouse is down | Holds the data and writes it when ClickHouse is back. Nothing is lost or doubled, and the log says why every minute. See [ADR 0046](decisions/0046-refuse-data-instead-of-splitting-traces.md) |
| The receiver is killed, or the machine loses its power | What ClickHouse confirmed is on the disk and stays. What the receiver still held is gone, which is 5 to 8 seconds of traffic, and everything since ClickHouse went down when it was. See [ADR 0069](decisions/0069-no-journal-in-the-receiver.md) |
| The receiver stops or is updated | Writes all that it holds before it ends, also traces that aren't complete, so nothing is lost. See the [limits](#limits) for those |
| The disk is full | ClickHouse refuses to store, so the same as when it is down. See [when the disk gets full](retention.md#when-the-disk-gets-full) |
| ClickHouse refuses one row | Finds it by writing halves of the batch, skips it and says so in the log |
| ClickHouse needs long to store | Waits up to 5 minutes for the answer. Sending the same rows again would only add to its work |
| PostgreSQL is down | Keys that were used before keep working. Nobody can push them out of the memory with wrong ones |
| Too much load, or the database is down for long | Reaches its ceiling and answers 503 with `retry-after: 1`, so the SDK sends again |
| An upload stalls while the process stops | Waits 5 seconds for it, then writes what it has |

## The memory ceiling

`INGEST_MEMORY_MB` limits what the receiver holds for all projects together: requests on their way, spans that wait for the rest of their trace, and rows that wait for ClickHouse. It looks whether there is room before it reads a request, with the size that the request announces, and once more before it decompresses what it read. That holds for reported deploys too, and nothing is read without a key that works.

- Rows wait as the JSON that will be sent, so their size is exact. The size of spans is estimated from their texts
- The process needs more than that. At the default of 256 MB it takes up to 480 MB while it waits for ClickHouse, and up to 830 MB under high load, because garbage comes on top
- No trace is passed on early to make room, because each part of it would count as a request of its own. So the ceiling also limits how many traces per second fit: each waits 3 to 8 seconds, which is about 3,000 per second with 256 MB and 1,200 with 64 MB
- A project may hold 16 times as much as it leaves free. So one alone gets 94% of the ceiling, several that send too much get equal parts, and a quiet one always gets in. See [ADR 0066](decisions/0066-a-fair-part-of-the-memory-for-every-project.md)
- One request can become 64 MB of rows. Above that it gets a 413, because every row repeats the names that the request has once
- An SDK doesn't hold on forever, see [what each does](sdk-capabilities.md#sending-privacy-and-safety). When the ceiling is reached for longer than that, requests are missing in the numbers, so raise it when the log says that the backlog is full although ClickHouse works

## Load test results

Run with `bun run load-test` on 2027-01-02, on a 4 CPU, 16 GB machine that ran the sender, the receiver, the databases and other programs together. A simulated trace has 15 spans on average.

**The numbers don't change with sampling.** Four projects got the same traces. Services sent up to 5 seconds apart and 5% was sent twice. Meanwhile PostgreSQL was down for 35 seconds and ClickHouse for 15.

| Random sample (%) | Traces | Requests | Failed | p50 (ms) | p95 (ms) | Spans kept |
| --- | --- | --- | --- | --- | --- | --- |
| 100 | 2,000 | 3,703 | 66 | 47.71 | 399.901 | 31,074 (100%) |
| 25 | 2,000 | 3,703 | 66 | 47.71 | 399.901 | 9,553 (31%) |
| 5 | 2,000 | 3,703 | 66 | 47.71 | 399.901 | 3,177 (10%) |
| 0 | 2,000 | 3,703 | 66 | 47.71 | 399.901 | 1,334 (4%) |

**Memory has a ceiling.** Held data was limited to 64 MB, and the load was raised past what the receiver could take. The memory figure is for the whole process.

| Sent (traces/s) | Really received (traces/s) | Batches asked to send again | Peak memory (MB) |
| --- | --- | --- | --- |
| 400 | 405 | 0 | 138 |
| 1,600 | 1,318 | 232 | 285 |
| 6,400 | 1,138 | 23,011 | 359 |
| 12,800 | 1,164 | 93,983 | 382 |

The sender never gives up, so all 169,600 traces were counted once in the end. Until projects got [parts of the ceiling](decisions/0066-a-fair-part-of-the-memory-for-every-project.md), one alone got about 6% more in.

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

The last two tables and the minute of overload were measured on 2026-12-28 with the sender of the load test, but aren't part of it. The received rate includes waiting to send again, and the sender used the same CPUs. [Evaluation](evaluation.md) measures how much one receiver takes on a CPU of its own.

## Limits

- The preview looks at requests that are already saved, so it doesn't count traces kept because they hadn't finished when the receiver stopped waiting as "slow"
- If a caller keeps working for more than 8 seconds after the service it called has answered, that service is also counted as the start of a trace. The same happens when the ceiling is reached and only the caller's part is refused for that long
- A step that arrives after its request waits 60 seconds and is kept as slow, when the request had called something that sends no traces, was called by something like that, such as a browser, or queued a job that hasn't arrived
- The time by layer of a request leaves out requests that are more than 30 levels below it
- An error in a request or job that runs for more than 60 seconds doesn't know its route, and not whether the request failed because of it, unless it arrives after the last part was passed on. Of errors spread evenly over the work, that is 55% in 2 minutes, 87% in 5 and 98% in 10. Work of up to a minute has none. Until the work ends, such an error counts as one that did harm, and then the worker [fills in both](error-grouping.md#what-an-error-did). They stay unknown in work of more than a day, and when its trace has more than 50 steps inside each other above the error
- A stream that stays open for more than 60 seconds is kept whatever share is kept, when a step of it ended before that. Until it ends, it looks like a request that hangs. When it began its answer after more than 100 steps, its time by layer is an estimate
- When `ingest` restarts, the parts of a trace that arrive before and after count apart. With services that send up to 5 seconds apart, a service that was called then counts as the start of a trace, about as often as traces start in one second
- If `ingest` is stopped while ClickHouse is down, the data held in memory is lost

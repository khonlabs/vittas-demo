# 0046 Refuse data instead of splitting traces when memory is full

Status: accepted (2026-12-28). Takes the place of [ADR 0012](0012-hold-until-written.md). Projects have shares since [ADR 0066](0066-a-fair-part-of-the-memory-for-every-project.md).

## Context

The receiver holds spans until their trace is complete, and rows until ClickHouse has them. Memory for that has a ceiling.

ADR 0012 let waiting traces use half of the ceiling and passed on the oldest ones early beyond that. Measured under load, every part of a split trace that came without its start counted as a request of its own: 62,099 requests of 60,000. That is the one number that must never be wrong. The ceiling was also not kept. It was checked before a request was read, so many requests at once got in together, and 184 MB were held where 64 were allowed.

## Decision

- **A trace is never passed on early to make room.** At the ceiling the receiver answers 503 with `retry-after: 1`, and the sender keeps the data.
- **The ceiling counts everything that is held**: rows as the exact JSON that will be sent, and spans by the size of their texts. The receiver looks at it before it reads a request, and again before it decompresses what it read.
- **What one request can cost has limits of its own**, such as on the number of items, the length of texts and the buckets of a histogram. A small compressed request could otherwise take gigabytes or seconds, for everybody.
- These stay as they were in ADR 0012: a failed write is tried again without an end and with the same token, so ClickHouse never counts it twice. The same batch from an SDK is recognized by its hash. Keys that were used before keep working while PostgreSQL is down.

## Consequences

- Requests are counted exactly, also under load and when services send seconds apart.
- With the same ceiling, fewer traces per second get in, because each one waits 3 to 8 seconds. That is about 3,000 per second at the default of 256 MB. A smaller `INGEST_MEMORY_MB` refuses sooner.
- Refused data only arrives if the sender keeps it. Our SDK for JavaScript holds 16 MB of each kind. The ones for other languages try for a few seconds.
- If `ingest` is stopped while ClickHouse is down, the held data is lost, and the log says how much.

## Alternatives not chosen

- **Pass on the oldest traces early**, as before. It takes more load, but the numbers are wrong exactly when people look at them.
- **Remember which traces were split and correct the counts later.** The parts can be minutes apart, and rows in ClickHouse can't be changed cheaply.
- **A share of the ceiling for each project.** An installation belongs to one small team, and a share that nobody uses is wasted memory.
- **A queue on disk or a message broker** survives a sudden stop, but is one more thing for a small team to look after.

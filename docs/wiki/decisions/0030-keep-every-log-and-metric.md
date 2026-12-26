# 0030 Store logs and metrics as they arrive, and add up when reading

Status: accepted (2026-12-26)

## Context

Vitthas only took traces. A trace says which step failed, but not what the app wrote about it, and it cannot say that the whole process was short of memory or that customers stopped ordering. The project owner asked for logs and metrics too.

Two questions had no obvious answer.

- [Sampling](../sampling.md) drops the steps of most ordinary traces. Should their logs go as well?
- OpenTelemetry sends most counters as a total since the process started, from every process on its own, and starts again from zero after a restart. When does that turn into "42 orders in these 10 minutes"?

## Decision

- **Every log is kept**, whatever sampling decides about its trace. A log has the ID of its trace and step when it was written during a request, so the two lead to each other.
- **Every point of a metric is stored as it came**, one row each, in one table for gauges, counters and histograms. How much a counter grew is worked out in the query, from each point and the one before it in the same series.
- Both go through the same receiver as traces: the same key, memory ceiling, protection against batches sent twice, and retries. They don't wait for a trace to be complete.
- The SDK sends both without setup, and either can be turned off with the variable that OpenTelemetry defines for it.

We measured the queries of the pages over 30 days of made-up data, on 4 CPUs that the sender did not use at the same time.

| Query | Rows in 30 days | Seconds |
| --- | --- | --- |
| Newest 100 logs and how many there are | 20 million | 0.07 |
| Search logs for a text that is in 406 of them | 20 million | 1.5 |
| Bars over time for that search | 20 million | 0.25 |
| List of every metric with its trend | 4.3 million | 1.3 |
| One metric | 4.3 million | 0.1 to 0.4 |

## Alternatives

| Alternative | Why not |
| --- | --- |
| Drop logs together with their trace | The log that explains an incident is often written by a request that answered normally, and most logs belong to no request at all. A log is also far smaller than the steps of a trace |
| Turn totals into increases in the receiver | It would have to remember the last point of every series. A restart of the receiver loses that, and a batch that arrives late or twice makes numbers wrong for good |
| Rows added up per minute, as in `request_stats_1m` | The points already come once or twice a minute, so there is nothing to add up |
| A text index on logs | A month of searching takes 1.5 seconds without one. It can be added later without changing anything else |
| Prometheus and Loki next to Vitthas | Two more systems to run on a small machine, and no way to go from a log to its request in one query |

## Consequences

- Logs take space that sampling cannot lower. The Usage page shows how much, `RETENTION_DAYS` limits it, and an app can stop sending them.
- A counter whose points are more than 5 minutes apart loses the growth between them at the start of a range.
- A percentile of a histogram is as exact as the buckets the app chose.
- Issues, alert rules and AI explanations still come from traces only.

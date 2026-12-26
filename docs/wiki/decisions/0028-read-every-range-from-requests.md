# 0028 Read every time range from `requests`

Status: accepted (2026-12-26), changes one consequence of [ADR 0005](0005-clickhouse-schema.md)

## Context

The pages used to show at most 24 hours, and ADR 0005 expected longer ranges to read `request_stats_1m`, which has one row per route and minute. Now people can choose 7 days, 30 days, or any period of their own.

`request_stats_1m` can't answer everything the pages ask. It has no single requests, no path to search in, no split by status, and no time per service. A page would read its numbers from one table and its list and dots from another, and they would stop matching as soon as someone filters.

## Decision

Pages read `requests` for every range, with the same queries. `request_stats_1m` stays for alert rules and for counting health checks, which ask the same few questions again and again.

We measured it with 43 million requests over 30 days, which is 1,000 per minute, on 4 CPUs. Seconds for one query:

| Query | 7 days, `requests` | 30 days, `requests` | 30 days, `request_stats_1m` |
| --- | --- | --- | --- |
| Numbers of the overview | 0.20 | 0.66 | 0.50 |
| Bars over time | 0.19 | 0.73 | 0.53 |
| Numbers per service | 0.52 | 2.2 | not possible |
| Numbers and trend per route | 0.72 | 3.2 | 0.89 |
| Dots | 0.24 | 0.79 | not possible |

One day takes at most 0.14 seconds for any of them, and the newest 25 requests of 30 days take 0.03. Merging the percentiles saved per minute costs nearly as much as computing them again, so the smaller table saves less than its size suggests.

## Alternatives

| Alternative | Why not |
| --- | --- |
| Read `request_stats_1m` above 24 hours, as planned | Saves about 2 seconds on one page, and brings a second version of every query, numbers that differ slightly, and filters that stop working |
| Another view with one row per hour | Faster for 30 days, with the same problems, and every custom range would have to start and end on the hour |
| Limit how long a custom range can be | `RETENTION_DAYS` already limits what there is to read |

## Consequences

- Counts are exact and every filter works in any range. The list, the dots and the numbers always describe the same requests.
- A live page of 30 days reads its data again every 5 minutes, so slow queries stay rare.
- At ten times this traffic, the routes page of 30 days would take around half a minute. An installation that large should get a view per hour for that page first.

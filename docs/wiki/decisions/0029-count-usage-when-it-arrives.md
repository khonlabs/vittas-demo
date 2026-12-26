# 0029 Count usage when it arrives, before compression

Status: accepted (2026-12-26)

## Context

Vitthas may charge for storage one day. Before that, a team already wants to know how much it stores in a month, and which project, service or route it comes from. Nothing kept that. Telemetry expires after 30 days, so an old month can't be added up later, and the size on disk belongs to a whole table and not to a team.

## Decision

- ClickHouse adds up every stored row in `usage_1d`, by day, project, kind, service and route. Each telemetry table has one materialized view that does it, so whatever is written is counted, and the receiver has nothing extra to do. The table never expires.
- A row counts on the day it **arrives**, in UTC, not on the day it happened. A day that is over never changes, and an app with a wrong clock can't add to a month that is closed.
- The size is `byteSize` of the row, before compression. It is the same whoever else shares the database and however well the data compresses.
- Everything that is stored counts: health checks, requests between services and sample data. Only spans of traces that were kept are stored, so the [sampling policy](../sampling.md) is the way to store less.
- An organization can have one monthly limit for all of its projects. It only shows and warns. The receiver never reads it and never refuses data because of it.
- The limit is a row in `usage_limit` and not a setting, because its messages in `usage_notice` belong to it and disappear with it.

## Consequences

- Counting starts with the update that brings this in. Earlier months stay empty.
- Real disk use is several times smaller than the page says, because ClickHouse compresses well. The page says that the size is before compression.
- Deleting a project deletes what it used, like the rest of its telemetry. Before anyone pays for usage, it has to outlive the project.
- A new telemetry table needs its own view and a kind in `UsageKindSchema`. [Usage](../usage.md) has the steps.
- A column can't be dropped from a telemetry table while its view uses `byteSize(*)`. See the [stack notes](../stack-notes.md#clickhouse-and-hypequery).

## Alternatives not chosen

- **Counting in the receiver** would need a second write that can fail on its own, and the two would drift apart.
- **Asking ClickHouse for the size of its tables** gives the size after compression of everyone together, and forgets what expired.
- **The day it happened** fits the charts of requests better, but data that arrives late would change a month that was already closed.
- **Refusing data above the limit** would leave a team blind at the moment its traffic is highest, which is when it needs the data.

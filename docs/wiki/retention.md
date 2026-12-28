# How long data is kept

One setting for the whole installation says how long telemetry stays and how much of the disk it may use. The person who installed Vittas changes it at **Server settings > Storage** (`/server/storage`). The reasons are in [ADR 0039](decisions/0039-the-worker-deletes-old-days.md).

## What is kept for how long

| Data | Tables | Default |
| --- | --- | --- |
| Requests, traces, errors, logs | `requests`, `spans`, `exceptions`, `logs` | 30 days |
| Metrics, counts per minute, groups of errors | `metric_points`, `request_stats_1m`, `error_groups` | 90 days |
| All of these together, without `error_groups` | | Half of the disk |
| Usage by day, versions of a service | `usage_1d`, `service_versions` | Always |
| Accounts, projects, issues, alerts, settings | PostgreSQL | Always. Only expired public links, tokens and unused assistants go |

What is never deleted grows with people, routes and deploys and not with traffic, so it stays small.

- **Whole days in UTC go, the oldest first.** A day goes once its last moment is too old. Counts per minute go by the week
- **Above the size limit, every table loses its oldest day** until the rest fits. So everything goes back equally far, and older metrics go before any request does
- **A day that is not over always stays.** A limit that is smaller than one day of data can't be held
- **Everything of a project from [an import](export-and-import.md) counts as new from that day**, however old it is. Other projects are not affected, so a day can lose only some of its projects. `telemetry_import` has the projects and the moment, and `importedProjects` in `packages/core` uses it
- Numbers stay at least as long as the requests they belong to. The page and the API refuse anything else
- The page refuses a size limit above the size of the disk, which would never delete anything. It warns when other things take so much of the disk that it would be full before the limit comes
- The `delete-old-telemetry` job checks every 10 minutes and reads the setting each time, so a change needs no restart. ClickHouse frees the disk about 8 minutes after that

`partsToDelete` in `packages/core` decides what goes. The page asks the same function before it saves, so the size it warns about is the size that is deleted.

## How much disk that is

Measured with one day of the sample data repeated over 30 days: 1.5 million requests with 8 steps each, and every trace kept. These are bytes on the disk, after compression.

| One | Takes |
| --- | --- |
| Request with its trace | 380 bytes, of which 270 are the trace |
| Line in the log | 37 bytes |
| Value of a metric | 8 bytes |
| Request in the counts per minute | At most 27 bytes. Fewer when a route is called more than once a minute |

For the default 30 and 90 days, this makes:

| Requests a day | Every trace kept | 10% of the traces kept |
| --- | --- | --- |
| 100,000 | 1.4 GB | 0.7 GB |
| 1,000,000 | 14 GB | 7 GB |

Apps with long queries or many logs take more. The Storage page shows the real size, and what it leads to at the pace of the last 7 full days (`forecastStorage`). To store less without losing days, [keep fewer traces](sampling.md).

The history of queries that ClickHouse writes itself only has queries that took more than a second, for 7 days. With every query in it, an installation with three quiet projects wrote about 70 MB a day.

## Add a table

1. Partition it by day, and don't give it a TTL
2. Add its name to `StoredTableSchema` in `packages/contracts`. Types then point to its age in `packages/core/src/retention.ts`, its partition in `packages/clickhouse/src/storage.ts` and its name on the page

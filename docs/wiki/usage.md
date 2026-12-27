# Usage

Usage says how much is stored in a month, what that consists of, and where it comes from. Two pages show it, and every member can open both:

| Page | Counts | Only there |
| --- | --- | --- |
| Usage of the organization (`/organization/usage`) | Every project together. Each project in its list leads to the page of that project | The monthly limit |
| Usage of a project (`/settings/usage`) | One project | Its share of what the organization stored |

Both are the same `UsageReport` in `features/usage`, and the API adds both up with `usageOf`. They prepare for billing, but nothing is charged. The reasons for how it counts are in [ADR 0030](decisions/0030-count-usage-when-it-arrives.md).

## What counts

| Kind | One record is | Stored |
| --- | --- | --- |
| Span | One step of a trace | Only for traces that [sampling](sampling.md) kept |
| Request, job | One entry span that a service received | Always |
| Log | One line that an app wrote | Always |
| Metric | One value that a process reported for one metric. An app with nothing but the three metrics of its process adds 6 a minute | Always |
| Error | One recorded exception | Always |

- The size is before compression, so it is several times what the [Storage page](retention.md) shows for the disk, and 1 GB is 1,000,000,000 bytes. Days and months are in UTC, so everyone in a team sees the same month
- A route counts with the spans and errors of its requests, including those of a request from another service that it answered. Spans outside of any request, logs and metrics have no route and appear as "Outside of requests"
- The same query, `usageByDay`, gives the total for the pages and for the messages, so they never disagree

## The end of the month

`estimateMonth` in `packages/core` takes what is stored so far and adds the average of the last 7 full days for the time that is left. There is no estimate before the first full day.

## The monthly limit

Admins set one limit for all projects together. It never stops data from being received.

- The `watch-usage-limits` job checks every minute. When a share that they picked is reached (50, 80, 90 or 100%), it saves a message in `usage_notice`. If several are reached at once, only the highest one is sent
- A share is told once a month. After a change of the limit it starts over, and removing the limit also removes messages that wait
- Messages go to the [destinations](alerts.md#destinations) that the admin picked, or nowhere without any. They go out through the same queue as alerts, with the same [retries](alerts.md#delivery) and formats. A webhook gets `UsageWebhookSchema` in `packages/contracts`

## Add a kind

A new telemetry table has to count too, and it has to be [deleted when it is old](retention.md#add-a-table). The job that deletes the data of deleted projects also finds them through `usage_1d`.

1. Add a materialized view to `usage_1d` in the migration that creates the table. Copy one from `0004_usage.sql`, or from `0005_logs_and_metrics.sql` when the data has no route
2. Add the kind to `UsageKindSchema`. Types then point to its label and color in `apps/web/src/lib/usage-kinds.ts`
3. Give it a `--u-*` color in `styles.css` for both themes, and check it against the ones next to it for color blindness
4. Test that the view counts it in `packages/clickhouse/src/clickhouse.integration.test.ts`

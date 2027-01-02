# Issue detection

Every minute the worker checks whether anything got worse or is unusually slow, and saves it as an issue with evidence, so nobody has to watch charts. Errors have their own page, [Error grouping](error-grouping.md). The reasons for how we compare are in [ADR 0013](decisions/0013-compare-deploys-with-confidence.md).

## Detectors

They are in `apps/worker/src/detect`. Each one reads the last 24 hours again on every run, so the same data always gives the same result.

| Kind | Raised when |
| --- | --- |
| `latency_regression` | We are 99.9% sure that a route got more than 20% slower after a deploy, more than it goes up and down by itself and not only because the process is new, and its p95 grew by more than 20% and 10 ms |
| `error_rate_regression` | We are 99% sure that the share of failures grew by more than 1 point after a deploy, with at least 5 failures |
| `repeated_query` | The same query runs 5 or more times in one step, takes more than 20 ms in total, and this happens in at least 3 requests |
| `slow_dependency` | One issue for each external service that a service waits for, with every route that does. For at least 2 minutes, half of the requests or more wait for an external service longer than the project's slow limit, waiting takes more than half of the request, and the odds of this being chance are below 1 in 10,000 for the route |

Every detector looks at one environment at a time. A slow staging opens no issue about production, and many fast requests on staging hide no slow ones in production. A problem in both is two issues, each with its own suspected deploy.

Latency only counts successful requests. Failed ones tend to end early or wait until they time out, so counting them would make a new error look like a faster route. A request whose caller left before the answer is not one of them either, because its time says how long the caller waited.

A [stream](adapters.md#answers-that-stay-open) is as slow as its answer, however long it stays open. What it does after the answer began is never the step that made it slower, and a query that it repeats while it is open is no `repeated_query`, because asking again and again is how many of them work.

`slow_dependency` looks for the stretch of time in which slow requests outnumber the others the most, in `packages/core/src/slow-stretch.ts`. It has no fixed hours, so a new outage counts from its first slow request, however long the route was fine before.

Nobody waits for a [health check](decisions/0021-hide-health-checks-when-reading.md), so its speed and its queries never become an issue. One that starts to fail after a deploy does.

## What counts as a deploy

A deploy is a change of the version that runs in one environment, so going back to an older version is one too. The reasons are in [ADR 0045](decisions/0045-a-deploy-is-a-change-of-the-running-version.md).

- `detectDeployments` in `apps/worker/src/jobs/detect-deployments.ts` finds them in the requests, every 15 seconds. A new version counts from its first request, and an older one once it has clearly taken over again
- `POST /v1/deploys` adds the commit, message, author and changed files, or a deploy that the requests don't show
- `packages/core/src/deploys.ts` answers which deploy a request ran on, and which version runs now

`compareDeploy` in `packages/clickhouse` serves both the worker and the deploy page. The verdict is in `packages/core/src/compare.ts`.

1. Take the traces that pass through the deployed service, and split them into before and after by the version each trace really ran on
2. Compare the 2 hours before with the 2 hours after, skipping the first 2 minutes while the new process warms up
3. Routes with too few requests look further, up to 24 hours, but never past another deploy to the same environment, of any service
4. When a route got worse, keep only the time right before and right after the deploy, as described below
5. If several services deploy to the same environment within 2 hours and the same route gets worse, blame the one whose own time in a typical request grew more, or that has more new errors of its own

There are five verdicts: failing more, slower, faster, about the same, and too quiet or too uneven to compare.

## What a route does by itself

Real routes get slower without a new version. A route that is called once a minute needs an hour to warm up after every deploy, and another program on the same machine makes a hundred requests in a row slow. On three real backends, 8 of the 12 routes that were called slower after a deploy were not slower any more a day later. So before a route counts as slower or faster, `packages/clickhouse/src/route-habits.ts` asks two more questions. The reasons are in [ADR 0058](decisions/0058-know-what-a-route-does-by-itself.md).

- **Does its speed go up and down anyway?** `packages/core/src/speed-swings.ts` measures how much the average of 10 minutes differs from the next ones, in the 7 days before the deploy and only while one version ran. The 10 minutes begin where they show the largest difference, because a slow stretch that falls into two of them looks half as slow. That is added to the margin of error, so a thousand requests within one slow quarter of an hour prove little
- **Is the process only new?** `packages/core/src/warm-up.ts` fits the requests since the deploy to a curve that falls with the square root of the number of calls, and reads where it ends. The route has to be more than 20% slower there too

When the 2 hours after a deploy can't answer that, the route is compared over a longer time, like one with too few requests.

## Whether the deploy did it

A deploy is only responsible for what changes at that moment. An outage of a payment provider five minutes later also makes the time after the deploy slower, so comparing two periods is not enough. The reasons are in [ADR 0024](decisions/0024-blame-only-what-changed-with-the-deploy.md).

**Routes that got worse.** `packages/core/src/abrupt-change.ts` looks for other moments when the route suddenly changed, by a certain (99.9%) and noticeable difference (20% in time or 1 point in failures).

- Before the deploy, only the time since the last such moment counts. A route that broke two minutes earlier was already like this, so the deploy did not do it
- After the deploy, only the time until the route suddenly got worse again counts. Requests during the warm-up help to show that the new version was fine, but a change within the first 2 minutes is still the deploy's
- What came later is an issue without a suspected deploy. It is left out when another issue says it better: `slow_dependency`, or the error behind the failures
- A route that gets slower little by little has no such moment, so a memory leak is still blamed on the deploy that brought it

**Errors, repeated queries and slow external services.** They name a deploy only when they start so soon after it that chance is a poor explanation. For errors that is counted in requests, see [Error grouping](error-grouping.md#the-suspected-deploy). For the other two, `suspectDeployOf` in `apps/worker/src/suspect-deploy.ts` allows 5% of the time that the problem had been absent on the version before, so after a day without it a repeated query has to show within 72 minutes. A deploy is cleared again when the first requests on the new version were fine and the share with the problem has certainly grown since. The first occurrence alone cannot tell, so the suspect can disappear within the first minutes of an issue.

Both only trust requests that say which version they ran on. An app that sends no `service.version` is still split by time alone.

## When fewer traces are kept

Counts, times and time by layer come from the `requests` table, which has every request, so detection doesn't change with the [sampling policy](sampling.md). Two things need kept traces:

- `repeated_query` on a fast route needs at least 3 kept traces within 24 hours
- The step that got slower. Without a trace from before the deploy to compare with, the evidence only names the layer and doesn't guess the step

We tested this with all three simulated systems. Keeping 100%, 25% or 5% of normal requests finds the same issues and causes. Keeping 0% still finds every route that got worse, but not repeated queries on fast routes.

## Evidence

Every issue has `Evidence` with IDs E1, E2 and so on, in the order to read them. It is stored as numbers and text, so it can be read after the traces expire. [AI explanations](explanations.md) only use this same evidence.

- Slower: the deploy, p95 before and after, the layer that grew the most in a typical request, and the step or query that takes more time, with one typical trace
- Failing more: the deploy, the share before and after, and up to three groups of errors that became more frequent
- Error: the type, the message, where it was thrown, and up to 5 frames of app code from the latest one
- Repeated query: the query without its values, the step that runs it, and the deploy it started with, if known
- Slow external service: the destination, the routes that wait for it, the time the one with the most slow requests spends waiting compared with normal, and an example trace

## Issue status

Issues follow the same rules as errors, in `apps/worker/src/issues.ts`, with two differences.

An issue that was resolved is only checked again on data after that moment, so old data still within 24 hours doesn't reopen it.

An issue whose problem has ended is resolved by itself, and the page says since when it is back to normal. The reasons are in [ADR 0059](decisions/0059-issues-resolve-by-themselves.md). It opens again like any other when the problem comes back. This needs proof too, so a route that is called fewer than 20 times a day keeps its issue until someone resolves it:

| Kind | Resolved by itself when |
| --- | --- |
| `latency_regression` | We are 95% sure that the route is less than 20% slower than before the deploy |
| `error_rate_regression` | The share of failures is not certainly higher any more, and we are 95% sure that less than half of the increase is left |
| `repeated_query` | At least 20 kept requests came since without repeating the query, and that would be luck in less than 1 of 100 cases |
| `slow_dependency` | It ended half an hour ago, and at least 20 requests came since |

A deploy that made something worse is watched for 7 more days. That is measured on the version that runs now, so a fix or a rollback ends it. The overview only names routes that are still worse by the same measure. Errors are never resolved by themselves, because a rare one that has not happened for a while is not fixed.

## Accuracy

`simulator.integration.test.ts` sends all three simulated systems through the real receiver, keeping 100% and then 5% of normal requests. It checks that every planted problem is found, that the right deploy is blamed, and that nothing else is raised at any time in the 24 hours, in steps of 30 minutes.

`bun run eval:regressions` compares how we find routes that got worse with the usual fixed thresholds: p95 up by more than 20% and 10 ms, or failures up by more than 1 point. It uses 30 simulated days from 3 systems that were never used for tuning. Like real ones, these have routes that go up and down by themselves, machines that are busy for a while and processes that are slow when they are new. Every method looks at a deploy 12 times within 6 hours, and what it said once counts. A result is only correct when the kind, route and deploy all match.

| Method | Planted problems found | False alarms | False alarms per system per day | Precision |
| --- | --- | --- | --- | --- |
| Fixed thresholds, by time only | 70/70 | 230 | 7.7 | 25.8% |
| Fixed thresholds, by time only, at least 20 requests | 70/70 | 179 | 6.0 | 30.9% |
| Fixed thresholds, by the version that really ran, at least 20 requests | 70/70 | 179 | 6.0 | 30.9% |
| Vittas before [ADR 0058](decisions/0058-know-what-a-route-does-by-itself.md) | 70/70 | 79 | 2.6 | 47.0% |
| **Vittas** | 70/70 | 13 | 0.4 | 84.3% |

Splitting by version makes no difference in this table because the simulated systems switch versions instantly. `detect-issues.integration.test.ts` covers two versions running side by side.

**Limits of these numbers.** The project's authors planted the problems, and chose how uneven the systems are. [Evaluation](evaluation.md) measures the same detection on real apps.

## What it can't find yet

- A route that gets slower without a deploy and without waiting for an external service, such as a table that grows until a query is slow. Use [alerts](alerts.md) for that
- That something else is at fault, when it starts before the route had enough good requests on the new version. The first 2 minutes always count as the deploy's. After that it takes about 40 good requests for an outage that hits every request, and 100 for one that fails a sixth of them
- That something else is behind an error that happened fewer than 5 times and came right after a deploy. That deploy stays the suspect, even if the cause was another service that restarted
- That a deploy brought an error, a repeated query or a slow external service, when it shows late: a rare error, a route with fewer than 20 requests on the version before, or a deploy that follows minutes after another. The issue then says how long after the deploy it started, and names no cause
- That a deploy is at fault, when its problem starts suddenly after many good requests, such as a connection pool that runs out. The issue is found, but names no deploy
- An outage of an external service that lasts less than 2 minutes. Errors from it are still found
- Routes with fewer than 20 requests on each side
- Apps that don't send `service.version` and have no CI reporting deploys
- Some rollbacks, unless CI reports them: with few requests, or when the old process never stopped. See [ADR 0045](decisions/0045-a-deploy-is-a-change-of-the-running-version.md#consequences)

## Adding a detector

1. Add a kind to `IssueKindSchema`, and evidence to `EvidenceSchema` if the existing types aren't enough
2. Write a `Detector` in `apps/worker/src/detect` and add it to `DETECTORS` in `detect-issues.ts`. The kinds that `knownIssues` reads need it too
3. Plant the problem in `packages/simulator` with its answer in `problems`. The tests then check both finding it and false alarms
4. Add its name, icon and advice in `apps/web/src/lib/issue-kinds.ts`. A new kind needs [an icon of its own](ui.md#icons)

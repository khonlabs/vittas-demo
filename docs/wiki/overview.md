# Product overview

Vittas tells small teams without DevOps why their backend broke. It knows the steps of the framework, not just HTTP and the database, and keeps the logs and metrics of the app next to them. The original brief is in the [raw sources](../sources/2026-12-22-project-brief.md).

## Product principles

- **Works right away.** One command installs it. An app with only standard OpenTelemetry can connect, and an adapter adds more detail.
- **Answers before data.** Every page starts with a measured conclusion, then gives the charts and lists to check it.
- **Numbers you can trust.** They always count every request, no matter how many traces sampling keeps. Health checks are the only ones left out, and pages say how many.
- **Easy to pass on.** What Vittas found can be sent as a link, as text or in public, because the person who has to fix it is often someone else.
- **Say so when we don't know.** Too little data, or something not computed yet, must never look like all is well.

## Where the Deep Tech is

| Technology | How it works | Code |
| --- | --- | --- |
| Tail-based Sampling | Waits for the complete trace, then decides by what really happened: failed, slow, or picked at random. Every request is still counted. [Details and test results](sampling.md) | `apps/ingest/src/pipeline`, `packages/core/src/sampling.ts` |
| Trace-Deploy Correlation | Ties each trace to the version it ran on, compares the same route before and after a deploy by layer with confidence intervals, checks that the change came at that moment, and names the deploy a new error came from. See [Issue detection](detection.md) | `packages/clickhouse/src/compare-deploy.ts`, `packages/core/src/compare.ts`, `packages/core/src/abrupt-change.ts`, `apps/worker/src/detect`, `apps/worker/src/suspect-deploy.ts` |
| Error Fingerprinting | Groups the same error by its type, its message without the parts that change, and the app function where it happened. Learns which other words are values from messages that differ. See [Error grouping](error-grouping.md) | `packages/core/src/fingerprint.ts`, `packages/core/src/learned-errors.ts`, `apps/worker/src/errors` |

The status of each part is in the [plan](plan.md).

## Glossary

| Term | Meaning in this system |
| --- | --- |
| Organization | One team. Members see all of its projects and outsiders see none. A person can be in several. See [ADR 0016](decisions/0016-organizations-own-projects.md) |
| Owner, admin, member | Roles in one organization. Members only look. Admins also change projects, settings and people. Owners also delete the organization and manage other owners. See [ADR 0027](decisions/0027-members-only-look.md) |
| Operator | The person who installed Vittas, by creating its first account. Manages settings that all organizations share and creates password reset links. Only their own organizations reach the private network. Screens say "the person who installed Vittas" |
| Project | A group of services that work together. They share a set of API keys, so a trace can cross services |
| Service | One app, by its `service.name`. Vittas finds it in traces, with no registration |
| Environment | Where a service runs, such as `production` or `staging`. The app names it, and one that doesn't is in `default`. The same service in two environments has nothing in common but its code. See [ADR 0048](decisions/0048-environments-never-mix.md) |
| Deploy | The moment when another version of a service started to run in an environment, which can also be an older one. See [Issue detection](detection.md#what-counts-as-a-deploy) |
| Service map | The services of a project and which calls which, read from traces that were kept. Includes the data stores each one uses |
| Request | One entry span: an HTTP request or a job that one service received. Pages only count the ones that start a trace |
| Health check | A request from a machine that only asks whether a service is up. Kept, but not counted with the other requests. Each project lists its paths. See [ADR 0021](decisions/0021-hide-health-checks-when-reading.md) |
| Uptime check | A call that Vittas makes to an address on a schedule, to see whether it is up. A health check comes from another machine and is only received. See [Uptime](uptime.md) |
| Usage | What a project or a whole organization stores in a month: its spans, requests, jobs, logs, metrics and errors, and their size before compression. See [Usage](usage.md) |
| Monthly limit | How much an organization wants to store in a month. Vittas warns when it gets close, and never stops receiving data |
| Storage | How long this installation keeps telemetry and how much disk that takes, after compression. See [How long data is kept](retention.md) |
| AI assistant | An app such as Claude or ChatGPT that a person connected, so it can read Vittas for them. Not the AI that explains issues and answers questions inside Vittas. See [AI assistants](assistants.md) |
| Layer | A shared step that every framework maps to, such as `guard`, `handler` or `db` |
| Native name | What a framework itself calls that step, such as `beforeHandle` |
| Self time | The time of a span that is not inside its child spans. All layers add up to the time of the request |
| Log | One line that an app wrote with its logger. Written during a request, it knows the step that wrote it. See [Logs and metrics](logs-and-metrics.md) |
| Metric | A number that an app reports again and again. A counter only adds up, a gauge goes up and down, and a histogram holds the spread of many measurements |
| Process | One running copy of a service. Each one has its own memory and counts on its own |
| Issue | Something wrong that Vittas found in one environment, with evidence. Covers grouped errors and performance problems |
| Handled error | An error that the app caught, so the request went well. See [What an error did](error-grouping.md#what-an-error-did) |
| Background error | An error that a library ran into outside of any request, and that did nothing |
| Public link | Opens a copy of one issue, error or request without signing in, for 30 days. See [Sharing](ui.md#sharing) |

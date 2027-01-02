# Plan

## Stage

Vittas is in proof of concept (POC) development. We are still finding out what the product should be, so anything can be tried, torn down, redone or restructured: features, pages, the API, the schemas, the SDKs and the structure of the code. How it was before doesn't matter, and backward compatibility is not needed. The [request](../sources/2026-12-27-proof-of-concept.md) is from the project owner.

- **Code**: replace the old way completely, with its tests and docs. Leave no redirects, aliases, fallbacks or code that only reads old data
- **Decisions**: an ADR says why something is the way it is, not that it has to stay. To go another way, write a new ADR and change the status of the old one
- **Stored data**: a migration may drop it instead of converting it
- **SDKs**: the receiver may stop accepting what older versions send. A published file still can't change under the same version number, because the build and the release check it. Raise `SDK_VERSION` instead, as in [Changing the SDK](adapters.md#changing-the-sdk)
- **Releases**: people can already install Vittas. When a change makes them start over or update the SDK in their apps, say so in the title of the pull request, because the release notes are made from the titles

"Done" below means that it works today, not that it is final.

This stage lasts until the project owner ends it. Then update this section, the README, AGENTS.md and the pages that link here.

## Status

| Part | Status |
| --- | --- |
| Design documents, schemas, API contracts, CI, wiki | Done |
| One-command install, first account, projects, API keys, waiting for the first trace | Done |
| [Sign-up](onboarding.md#people-who-sign-up) for anyone, with a confirmed address, an app to look at before the first organization, and password links by email | Done. It is open after an update, unless `ALLOW_SIGN_UP` says otherwise. A limit on what one organization can store is not planned yet |
| Install from one downloaded file, image for Intel and ARM, release workflow | Done, 0.1.0 is published. See the [README](../../README.md) and [Operate](operations.md) |
| Receive OTLP, assemble traces, self time, fingerprints, write to ClickHouse | Done |
| Receive [logs and metrics](logs-and-metrics.md), send them from the SDK, logs and metrics pages, logs in their trace | Done |
| Logs, metrics, traces and errors [lead to each other](logs-and-metrics.md#how-they-lead-to-each-other) by trace ID | Done. Metrics need SDK 0.8.0 |
| A. [Tail-based sampling and receiver resilience](sampling.md) | Done |
| Overview (request count, response time, failures), requests, timeline of a trace | Done |
| Streams count [until their answer began](decisions/0060-a-stream-takes-until-its-answer-began.md) | Done. Needs SDK 0.14.0 |
| Service map with a panel for each service | Done, see [Screens and writing](ui.md#pages) |
| Requests, issues and deploys open [in a panel](ui.md#the-panel) next to their list, which stands still meanwhile | Done |
| [Environments](ui.md#environments) told apart on every page, in detection and in alert rules | Done, see [ADR 0048](decisions/0048-environments-never-mix.md) |
| Our own icons, and Lottie scenes for waiting and empty pages | Done, see [Screens and writing](ui.md#icons) |
| Time range from 5 minutes to 30 days or any period, live or paused | Done, see [Screens and writing](ui.md#time-range) |
| One answer to [how a project is doing](decisions/0071-one-answer-to-how-a-project-is-doing.md), on every page and over MCP | Done |
| [Health checks](decisions/0021-hide-health-checks-when-reading.md) left out of the numbers, with the paths in the project settings | Done |
| Detect [deploys](decisions/0045-a-deploy-is-a-change-of-the-running-version.md) from versions in traces, also when an older one comes back, and accept `POST /v1/deploys` | Done |
| B. SDK and adapters for Elysia v1, NestJS and Hono, framework choice on the first-run page | Done, see [adapters](adapters.md) |
| B. SDKs for Express, Fastify, Koa, Go (Gin, chi, Echo, Fiber) and Spring Boot, served by the receiver | Done, see [What each SDK can do](sdk-capabilities.md). Needs SDK 0.7.0 |
| B. SDK for [Gorilla Mux](sdk-go.md#gorilla-mux) | Done. Needs SDK 0.13.0 |
| B. SDK for Laravel on PHP, served by the receiver | Done, see [The SDK for PHP](sdk-php.md). Needs SDK 0.8.0 |
| B. [SDK for Python](sdk-python.md) with FastAPI, Django and Flask | Done. Needs SDK 0.8.0, and 0.13.0 for Flask |
| B. The SDK for JavaScript [runs beside the OpenTelemetry of the app](decisions/0050-run-beside-the-opentelemetry-of-the-app.md) and [never replaces what the app can compare](decisions/0051-never-replace-what-the-app-can-compare.md), first of all for NestJS | Done. Needs SDK 0.12.0, and 0.13.0 for Elysia, Express and Fastify |
| B. [SDK for Next.js](adapters.md#nextjs) 15 and 16, on Node.js and Bun | Done. Needs SDK 0.13.0 |
| B. SDK for [TanStack Start](adapters.md#tanstack-start) with React | Done. Needs SDK 0.13.0 |
| B. The SDK for Java [runs beside the OpenTelemetry of the app and sends by itself](decisions/0053-the-java-sdk-runs-beside-opentelemetry.md), and [leaves alone what the app could notice](sdk-java.md#what-must-not-change) | Done. Needs SDK 0.13.0 |
| B. SDK for Go's [`net/http`](sdk-go.md#nethttp) without a framework | Done. Needs SDK 0.13.0 |
| B. [SDK for .NET](sdk-dotnet.md) with ASP.NET Core, whose core is [proven](sdk-dotnet.md#what-is-proven-and-what-is-tested) | Done. Needs SDK 0.13.0 |
| [Normal and Advanced](decisions/0034-two-views-of-the-same-data.md) views of the same data, and one [Requests](ui.md#requests) page for everything about requests | Done, see [Screens and writing](ui.md#normal-and-advanced). [Data transfer](adapters.md#how-big-requests-and-answers-are) needs SDK 0.6.0 |
| Every screen rebuilt with [fewer pages](decisions/0035-fewer-pages-and-public-links.md), and [sharing](ui.md#sharing) as a link, as Markdown or in public | Done |
| Error grouping with measured accuracy, reopening issues that happen again | Done, see [Error grouping](error-grouping.md) |
| Errors say [what they did](error-grouping.md#what-an-error-did), and only blame a deploy [when chance is unlikely](decisions/0065-blame-a-deploy-when-chance-is-unlikely.md) | Done. Apps in Go and Python need SDK 0.14.0 |
| Compare before and after a deploy, detectors for latency, error rate, repeated queries and slow external services, issues page | Done, see [Issue detection](detection.md) |
| Detection that knows [how a route goes up and down by itself](decisions/0058-know-what-a-route-does-by-itself.md), and issues that [resolve by themselves](decisions/0059-issues-resolve-by-themselves.md) | Done |
| E. AI explains issues and cites evidence, AI settings | Done, see [AI explanations](explanations.md) |
| E. [Questions to AI](decisions/0072-ask-ai-about-one-thing-at-a-time.md) about an issue or a request, in a chat next to it | Done, see [Questions](explanations.md#questions) |
| F. Alert rules with [templates](alerts.md#templates) and a preview on past data, delivery by webhook and email, settings for email services, SMTP or any HTTP API | Done, see [Alerts](alerts.md) |
| F. [Alerts of the whole team](decisions/0037-alerts-belong-to-the-organization.md): rules for all projects, shared destinations, email to everyone with a switch for each person | Done, see [Alerts](alerts.md#whose-setting-it-is) |
| F. Rules [about a level and about what is new](decisions/0067-two-kinds-of-alert-rules.md), judged by how sure the numbers are | Done |
| F. [Emails that show what broke](alerts.md#the-email), with a chart, the worst routes, errors, lines of code and deploys | Done |
| [Uptime](uptime.md) of addresses, with alerts when one is down | Done in its basic version, which checks from one place |
| G. [Organizations](decisions/0016-organizations-own-projects.md) with [owners, admins and members](decisions/0027-members-only-look.md), settings pages, sample data, forgotten passwords | Done, see [First run](onboarding.md) |
| [Export everything and import it again](export-and-import.md), also into a newer version | Done |
| Export and import of [one organization or project](decisions/0049-customers-move-their-own-data.md), by the people who manage it | Done |
| Monthly usage of an organization and of each project, by service and route, with a limit that sends messages | Done, see [Usage](usage.md). Charging for it is not planned yet |
| [How long data is kept](retention.md) and how much disk it may use, on a page instead of in `.env` | Done, see [ADR 0039](decisions/0039-the-worker-deletes-old-days.md) |
| An installation [recovers by itself](operations.md) from a power cut and a full disk, and [says when it does not work](operations.md#troubleshooting) | Done, proven by `bun run test:recovery` |
| [AI assistants](assistants.md) such as Claude and ChatGPT read Vittas over MCP, after signing in with OAuth | Done. Connecting the real ChatGPT, Grok and Gemini needs a public installation |
| H. SDK overhead, receiver capacity and detection on real apps measured, with tables and charts for chapter 4 | Done, see [Evaluation](evaluation.md) |
| H. The study that compares finding a cause with Vittas and with logs | Ready to run, needs participants |
| Everything else | See the parts below |

## Remaining parts

### B. SDKs and adapters

Done for 20 frameworks. Publishing to npm is left, which needs the project owner's account. See [ADR 0014](decisions/0014-serve-sdk-from-ingest.md). The other languages come from the receiver, see [ADR 0036](decisions/0036-receiver-is-the-registry-for-go-and-java.md) and [ADR 0042](decisions/0042-python-installs-a-file.md).

The overhead that [Evaluation](evaluation.md#sdk-overhead) measured is the one for Elysia and NestJS. The others only had one short run by hand, with 0.1 to 0.5 ms more CPU per request, and [0.8 to 2.3 ms](sdk-php.md#overhead) for Laravel. `eval:overhead` has to include them before anyone quotes a number. How accurate [error grouping](error-grouping.md#accuracy) is for Go, Python, Java, PHP and .NET was not measured.

### C. Routes and error fingerprinting

Done.

### D. Trace-deploy correlation and issue detection

Done.

### E. AI explains issues and answers questions from evidence

Done. Measuring with the real Claude is left, which needs the project owner's API key. The steps are in [AI explanations](explanations.md).

### F. Alerts

Done.

### G. Settings and the rest of the first run

Done. Someone who has never seen the system still has to follow the screens before Midway.

### H. Evaluation

SDK overhead, what one receiver can take and detection on real apps are measured. The tables and charts for chapter 4 are ready, with steps to repeat them. See [Evaluation](evaluation.md).

Left is the study of how fast people find a cause compared with logs. Its data, tools and analysis are ready, but it needs 12 to 16 participants and someone to sit with them. The steps are in the [study guide](../../evaluation/root-cause/README.md).

The study uses the recordings from before [ADR 0024](decisions/0024-blame-only-what-changed-with-the-deploy.md), which hold raw traces. Participants see them through the current detection, so the slow payment provider is no longer blamed on a deploy.

## Order

```mermaid
flowchart LR
  F0[Foundation] --> A[A sampling, done]
  F0 --> B[B adapters, done]
  F0 --> C[C routes and errors, done]
  F0 --> D[D deploys and issues, done]
  F0 --> F[F alerts, done]
  F0 --> G[G settings and organizations, done]
  D --> E[E AI, done]
  G --> E
  A --> H[H evaluation]
  B --> H
  D --> H
```

All three Deep Tech parts and the adapters that set us apart from competitors are done in A, B, C and D. What is left before the exam is the study in H.

## Places several parts touch at once

- `apps/web/src/server/app.ts`: each part edits its own line. Merge `main` often.
- The `issue` table: every detector writes through `saveIssues`, and the web app changes status through `setIssueStatus`. Error grouping writes the `error` kind. The other kinds belong to `detect-issues`.
- Migrations: whoever merges later creates a new file with `bun run db:generate` after pulling the latest `main`.

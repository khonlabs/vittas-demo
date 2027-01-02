# Vittas wiki

The project's memory, for people and LLMs. Read this page first, then open only the pages your work needs. The rules for keeping it up to date are in [AGENTS.md](../../AGENTS.md).

**Vittas is in POC development.** Anything on these pages can be changed, torn down or redone, and backward compatibility is not needed. See [Stage](plan.md#stage).

## Start here

- [Product overview](overview.md): what it does, for whom, and where each goal lives in the system
- [Plan](plan.md): the stage we are in, what is done, what is left, and what depends on what
- [Local development](development.md): run the system, add simulated data, write tests

## Design

- [UML and ER design documents](../design/README.md): the source of chapter 3 and its diagrams
- [Contracts between parts](contracts.md): the agreements that let several people work at once
- [Screens and writing](ui.md): which page answers what, sharing, how it looks, the states every part needs, and the words we use
- [First run](onboarding.md): signing up, what new and invited users see, the app without an organization, the sample data, and rules that keep it easy
- [Tail-based sampling and the receiver](sampling.md): which traces are kept, how the receiver survives failures, and load test results
- [Logs and metrics](logs-and-metrics.md): what the SDK sends, how logs, metrics, traces and errors lead to each other, how counters are added up, and how to add your own numbers
- [Error grouping](error-grouping.md): fingerprint rules, measured accuracy, and reopening issues
- [Evaluation](evaluation.md): SDK overhead, what one receiver can take, detection on real apps, and the study against logs
- [Issue detection](detection.md): comparing before and after a deploy, the threshold of each detector, and measured accuracy
- [Alerts](alerts.md): whose setting is whose, the two kinds of rules, when Vittas is sure, destinations, trying a rule on past data, retries, and webhook formats
- [Uptime](uptime.md): what counts as up, what it can't tell, and where the results are
- [Usage](usage.md): what counts as stored data, the estimate for the month, the monthly limit, and how to add a kind
- [How long data is kept](retention.md): the days and the size limit, what happens when the disk gets full, how much disk a request takes, and how to add a table
- [AI explanations and questions](explanations.md): what is sent to the AI, how we check that nothing is made up, and measured accuracy
- [AI assistants](assistants.md): the MCP server, how Claude, ChatGPT and others connect, and how to add a tool
- [Framework adapters](adapters.md): shared attributes, the SDK for JavaScript with its adapters, and how to add a framework
- [The SDK for Go](sdk-go.md): Gin, chi, Gorilla Mux, Echo, Fiber and `net/http`, and how it gets around what Go does not allow
- [The SDK for Python](sdk-python.md): FastAPI, Django and Flask, and how it gets into an app without slowing it down
- [The SDK for Java](sdk-java.md): Spring Boot, and why WebFlux is left out
- [The SDK for PHP](sdk-php.md): Laravel, and how it copes with an app that starts again for every request
- [The SDK for .NET](sdk-dotnet.md): ASP.NET Core, what is proven about it, and what is only tested
- [What each SDK can do](sdk-capabilities.md): every SDK next to the one for NestJS, with the reasons for what is missing

## Running it for real

- [README](../../README.md): the guide to self-hosting, from the first command to backups
- [Export and import](export-and-import.md): of an installation, an organization or a project. The file, how an old one fits a newer version, and what an import changes
- [Operate](operations.md): what is behind that guide, plus AI, members, alerts and troubleshooting
- [Stack notes](stack-notes.md): library behavior that has cost us time

## Decisions

- [0001 Use Bun workspaces only](decisions/0001-bun-workspaces.md)
- [0002 One image, three processes](decisions/0002-one-image-three-processes.md)
- [0003 Receive OTLP directly, without requiring a Collector](decisions/0003-otlp-without-collector.md)
- [0004 Count every request, keep only selected spans](decisions/0004-count-every-request.md)
- [0005 ClickHouse table design](decisions/0005-clickhouse-schema.md)
- [0006 Elysia runs inside TanStack Start](decisions/0006-elysia-inside-start.md)
- [0007 The first person to open it is the owner](decisions/0007-first-run-owner.md)
- [0008 No object storage yet](decisions/0008-no-object-storage-yet.md)
- [0009 Pin release candidate versions](decisions/0009-pin-release-candidates.md)
- [0010 Group errors by where they happen](decisions/0010-group-errors-by-place.md)
- [0011 Wait for a trace by evidence of what is missing](decisions/0011-wait-by-evidence.md)
- [0012 Hold data until it is written](decisions/0012-hold-until-written.md), replaced by 0046
- [0013 Compare before and after a deploy with confidence intervals](decisions/0013-compare-deploys-with-confidence.md)
- [0014 The trace receiver serves the SDK itself](decisions/0014-serve-sdk-from-ingest.md)
- [0015 Deliver alerts at least once with a fixed ID](decisions/0015-deliver-alerts-at-least-once.md)
- [0016 Organizations decide who sees what](decisions/0016-organizations-own-projects.md)
- [0017 Check AI answers against the evidence in code](decisions/0017-verify-ai-against-evidence.md)
- [0018 Organizations bring their own AI key](decisions/0018-organizations-bring-their-own-ai-key.md)
- [0019 Publish one compose file that names its own version](decisions/0019-publish-one-compose-file.md)
- [0020 Keep every published SDK file](decisions/0020-keep-every-sdk-file.md)
- [0021 Hide health checks when reading, never drop them](decisions/0021-hide-health-checks-when-reading.md)
- [0022 Queued work continues the trace, but is measured apart](decisions/0022-link-queued-work-but-measure-it-apart.md)
- [0023 Wrap the functions of an Elysia app instead of using `.trace()`](decisions/0023-wrap-elysia-instead-of-trace.md)
- [0024 Blame a deploy only for what changed at that moment](decisions/0024-blame-only-what-changed-with-the-deploy.md)
- [0025 Make the version from the code when there is no commit](decisions/0025-version-from-the-code.md)
- [0026 Send email over HTTP without the libraries of providers](decisions/0026-send-email-over-http.md)
- [0027 Members only look, admins manage](decisions/0027-members-only-look.md)
- [0028 Read every time range from `requests`](decisions/0028-read-every-range-from-requests.md)
- [0029 AI assistants connect with OAuth and only read](decisions/0029-ai-assistants-connect-with-oauth.md)
- [0030 Count usage when it arrives, before compression](decisions/0030-count-usage-when-it-arrives.md)
- [0031 Store logs and metrics as they arrive, and add up when reading](decisions/0031-keep-every-log-and-metric.md)
- [0032 People choose the organizations an assistant reads](decisions/0032-people-choose-what-an-assistant-reads.md)
- [0033 Send the last data while the process ends](decisions/0033-send-while-the-process-ends.md), replaced by 0047
- [0034 Two views of the same data](decisions/0034-two-views-of-the-same-data.md)
- [0035 Fewer pages, and links that anyone can open](decisions/0035-fewer-pages-and-public-links.md)
- [0036 The receiver is the registry for Go and Java too](decisions/0036-receiver-is-the-registry-for-go-and-java.md)
- [0037 Alerts belong to the organization, and people only choose their own inbox](decisions/0037-alerts-belong-to-the-organization.md)
- [0038 Link metrics to requests with exemplars and the name of the process](decisions/0038-link-metrics-with-exemplars.md)
- [0039 The worker deletes old days, by age and by size](decisions/0039-the-worker-deletes-old-days.md)
- [0040 An export names the migrations that made its tables](decisions/0040-an-export-names-its-migrations.md)
- [0041 The SDK for PHP sends by itself, without OpenTelemetry](decisions/0041-php-sdk-sends-by-itself.md)
- [0042 Python installs a file from the receiver, and not a name from an index](decisions/0042-python-installs-a-file.md)
- [0043 Rename to Vittas at once](decisions/0043-rename-to-vittas-at-once.md)
- [0044 Anyone can sign up, and an account comes before an organization](decisions/0044-anyone-can-sign-up.md)
- [0045 A deploy is a change of the version that runs](decisions/0045-a-deploy-is-a-change-of-the-running-version.md)
- [0046 Refuse data instead of splitting traces when memory is full](decisions/0046-refuse-data-instead-of-splitting-traces.md)
- [0047 Send what Vittas has not confirmed when the process ends](decisions/0047-send-what-is-not-confirmed-at-the-end.md)
- [0048 Environments never mix](decisions/0048-environments-never-mix.md)
- [0049 Customers move their own data, in a file without people or secrets](decisions/0049-customers-move-their-own-data.md)
- [0050 The SDK for JavaScript runs beside the OpenTelemetry of the app](decisions/0050-run-beside-the-opentelemetry-of-the-app.md)
- [0051 Never replace what the app can compare](decisions/0051-never-replace-what-the-app-can-compare.md)
- [0052 Listen to Next.js instead of wrapping it](decisions/0052-listen-to-next-js.md)
- [0053 The SDK for Java runs beside the OpenTelemetry of the app, and sends by itself](decisions/0053-the-java-sdk-runs-beside-opentelemetry.md)
- [0054 The SDK for Python runs beside the app and sends by itself](decisions/0054-python-runs-beside-the-app.md)
- [0055 The SDK for .NET listens to .NET and sends by itself, and its core is proven](decisions/0055-the-dotnet-sdk-sends-by-itself.md)
- [0056 The SDKs pass on what the caller said about sampling](decisions/0056-pass-on-what-the-caller-said-about-sampling.md)
- [0057 The SDK for Go runs beside the OpenTelemetry of the app](decisions/0057-the-go-sdk-runs-beside-opentelemetry.md)
- [0058 Know what a route does by itself before blaming a deploy](decisions/0058-know-what-a-route-does-by-itself.md)
- [0059 Issues resolve by themselves when their problem has ended](decisions/0059-issues-resolve-by-themselves.md)
- [0060 A stream takes as long as its caller waited for the answer](decisions/0060-a-stream-takes-until-its-answer-began.md)
- [0061 Look up names ourselves, for every address that people enter](decisions/0061-look-names-up-ourselves.md)
- [0062 Old days make room when the disk gets full](decisions/0062-old-days-make-room-on-a-full-disk.md)
- [0063 Several fingerprints lead to one issue](decisions/0063-several-fingerprints-lead-to-one-issue.md)
- [0064 An error says what it did](decisions/0064-an-error-says-what-it-did.md)
- [0065 Blame a deploy only when chance is a poor explanation](decisions/0065-blame-a-deploy-when-chance-is-unlikely.md)
- [0066 A fair part of the receiver's memory for every project](decisions/0066-a-fair-part-of-the-memory-for-every-project.md)
- [0067 An alert rule is about a level or about what is new](decisions/0067-two-kinds-of-alert-rules.md)
- [0068 Code says what code can know, and the AI explains the rest](decisions/0068-code-says-what-code-can-know.md)
- [0069 No journal on disk in the receiver](decisions/0069-no-journal-in-the-receiver.md)
- [0070 Note on Bun how an answer is made](decisions/0070-note-on-bun-how-an-answer-is-made.md)
- [0071 One answer to how a project is doing](decisions/0071-one-answer-to-how-a-project-is-doing.md)
- [0072 Ask AI about one issue or request at a time](decisions/0072-ask-ai-about-one-thing-at-a-time.md)

## History and sources

- [Log](log.md): what happened, in order
- [Course and thesis requirements](course.md): what the advisors ask for and where the proof is
- [Raw sources](../sources/README.md): the original brief and instructions

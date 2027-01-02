# Contracts between the parts

The parts can be built at the same time because they only talk through the contracts on this page. To change one, change it here and tell the parts that use it.

| Contract | Where | Written by | Read by |
| --- | --- | --- | --- |
| `fw.*` attributes and layers | `packages/semantics` | SDK and adapters | `ingest` |
| OTLP/HTTP with the `x-vittas-key` header: `/v1/traces`, `/v1/logs`, `/v1/metrics` | `apps/ingest/src/app.ts` | SDK, simulator, any app | `ingest` |
| Levels of logs, and the metrics that every process reports | `packages/semantics/src/log-levels.ts`, `metrics.ts` | SDK, simulator | `ingest`, `web` |
| SDK packages at `GET /sdk/<file>` for npm, `/sdk/python/<file>` for pip, uv and Poetry, `/sdk/go` as a Go module proxy, `/sdk/maven` as a Maven repository and `/sdk/composer` as a Composer repository | `packages/semantics/src/sdk.ts` | `scripts/pack-sdk` when `ingest` is built, and older versions from `packages/sdk/published` | The connect page, the user's app |
| `POST /v1/deploys`, with the key of the project | `ReportDeployInputSchema` in `packages/contracts` | The user's CI | `ingest` |
| Telemetry tables | `packages/clickhouse/migrations` | `ingest` only | `web`, `worker` |
| Metadata tables | `packages/postgres/src/schema` | `web`, `worker` | Every process |
| Which traces to keep, `decideSampling` | `packages/core/src/sampling.ts` | `packages/core` | `ingest`. The preview in `apps/web/src/server/queries/sampling.ts` has to use the same rules |
| `Job` for background work | `apps/worker/src/job.ts` | `apps/worker/src/jobs` | The scheduler |
| `saveIssues` saves issues and opens them again. In the same transaction it queues those that are worth a message now, which `isWorthAMessage` decides | `apps/worker/src/issues.ts` | Every detector | The `issue` and `alert_issue` tables |
| What an error did to the work around it, `ErrorImpact` and `isHarmless` | `packages/contracts/src/issue.ts`, `packages/core/src/impact.ts` | `packages/core` in `ingest`, and the worker for what arrived late | `web`, `worker` |
| How the jobs are doing, `job_run`, and what is late, `StatusSchema` and `HealthSchema` | `packages/postgres/src/job-runs.ts`, `packages/contracts/src/status.ts` | The scheduler, `apps/web/src/server/modules/status.ts` | `queries.status()` for pages, `/api/health` for monitors |
| `setIssueStatus` when a person changes the status | `apps/web/src/server/queries/issues.ts` | The pages of issues and errors | The `issue` table |
| `compareDeploy`, the effect of a deploy on every route | `packages/clickhouse/src/compare-deploy.ts` | `packages/clickhouse` | `web`, `worker` |
| Which requests are health checks, `isCounted`, `isHealthCheck` and `healthChecksOf` | `packages/clickhouse/src/health-checks.ts` | The settings page of the project, in `project.health_check_paths` | Every query in `web`, `worker` and `packages/alerts` that counts requests |
| `Detector` | `apps/worker/src/detect/finding.ts` | `apps/worker/src/detect` | `detect-issues` |
| `AlertConditionSchema`, what a rule is about | `packages/contracts/src/alert.ts` | `web`, from the rule form | `packages/core`, `packages/alerts`, `worker` |
| `latestMinute`, `measureLevel`, `readingOf`, `incidentsOf` and `isAbout`, when a rule alerts | `packages/alerts/src/measure.ts`, `packages/core/src/alert.ts` | `packages/alerts`, `packages/core` | `web` to look back, `worker` to send alerts |
| Alert messages, `AlertNoticeSchema` and `AlertWebhookSchema` | `packages/contracts/src/alert.ts` | `worker` | The `alert_notice` table, the user's webhook |
| Where messages go, `destination`, and `queueDeliveries` with a row in `delivery` for each receiver | `packages/postgres/src/schema/destination.ts`, `apps/worker/src/deliveries.ts` | `web` for destinations, `worker` for deliveries | Alert rules, the monthly limit, the `deliver-notifications` job |
| Uptime checks and their results, `uptime_check` and `uptime_result` | `packages/postgres/src/schema/uptime.ts` | `web` adds a check, `worker` writes the results | `web`, and `measureDown` in `packages/alerts` |
| What was stored, `usage_1d` and `usageByDay` | `packages/clickhouse/migrations/0004_usage.sql`, `packages/clickhouse/src/usage.ts` | A view for each telemetry table. See [Usage](usage.md#add-a-kind) | `web`, `worker` |
| Messages about a monthly limit, `UsageNoticeSchema` and `UsageWebhookSchema` | `packages/contracts/src/usage.ts` | `worker` | The `usage_notice` table, the user's webhook |
| Calls to an address that a user entered, `outbound`, and who may reach the private network, `ownedByOperator` | `packages/runtime/src/outbound.ts`, `packages/postgres/src/owned-by-operator.ts` | `packages/runtime`, `packages/postgres` | Webhooks, email services, uptime checks, AI and the documents of AI assistants in `web` and `worker`. Never call such an address with plain `fetch`, or look up its name with `dns.lookup` |
| What a public link shows, `SharedContentSchema` | `packages/contracts/src/share.ts` | `web`, when someone creates the link | The shared page. Copies are up to 30 days old |
| `listDeployments`, and `changeDeploys` to add or change one | `packages/postgres/src/deployments.ts` | `ingest`, `worker` | `web`, `worker` |
| Which deploy a request ran on and which version runs now, `deployAt` and `runningVersion` | `packages/core/src/deploys.ts` | `packages/core` | `web`, `worker` |
| Evidence of an issue, `EvidenceSchema`, and all that the AI can get, `AiEvidenceSchema` | `packages/contracts/src/evidence.ts` | Detectors, and `evidenceOf` in `web` when someone asks | Pages, AI |
| The guards `user`, `operator`, `organization`, `project` and `atMost` | `apps/web/src/server/guards.ts` | `apps/web/src/server/guards.ts` | Every module of the API |
| Sample projects, `project.sample` | `packages/postgres/src/schema/project.ts` | `web` sets `preparing`, the `prepare-samples` job sets `ready` | Pages |
| `explain` and `answer` ask the AI and check what it says against the evidence | `packages/ai/src/explain.ts`, `packages/ai/src/answer.ts` | `packages/ai` | The `explain-issues` and `answer-questions` jobs |
| Requests and results of explanations, `issue_explanation` | `packages/postgres/src/schema/issue.ts` | `web` creates the request, `worker` writes the result | The issue and error pages |
| Questions about an issue or a request and their answers, `chat_question` and `ChatSchema` | `packages/postgres/src/schema/chat.ts`, `packages/contracts/src/chat.ts` | `web` saves the question, `worker` writes the answer | The pages of issues, errors and requests |
| Settings of the instance and of organizations, `createSettings` | `packages/postgres/src/settings.ts` | The settings pages | `web`, `worker` |
| The AI connection of an organization, `AiSetting` | `packages/contracts/src/ai-setting.ts` | `/organization/ai` | `web`, `worker` |
| The tools at `/mcp` | `apps/web/src/server/mcp/tools.ts` | `apps/web/src/server/mcp` | AI assistants. They read names and descriptions again each time, so a tool can change. See [AI assistants](assistants.md) |
| The API of the web app | `packages/contracts` and `apps/web/src/server` | `apps/web/src/server` | `apps/web/src/lib/api.ts` |

## Add an endpoint

1. Write a module in `apps/web/src/server/modules` and add it to `app.ts`. The shapes of the request and the response are in `packages/contracts`.
2. Write the query in `apps/web/src/server/queries`. It returns what the schema in `packages/contracts` describes.
3. Add a test to `app.integration.test.ts` or a file next to it. Use `createTestApp()` and `signUp()` from `test-app.ts`, and `createTestDatabases()`, `createTestProject()`, `requestSpan()` and `storeTraces()` from `packages/testing`. `startIngest()` sends through the real receiver, and `startAiServer()` stands in for an AI provider.
4. Add the route to the table in `permissions.integration.test.ts`, under the lowest role that may use it. The test fails while a route is missing there.
5. Look at the page with the data of `bun run seed`.

A body can have 1 MB, and more gets a 413 before anything reads it. Only the parts of an import can be larger. What PostgreSQL can't save, such as a text with a NUL character, gets a 422, and an ID that can't exist gets a 404. `app.ts` does this for every route.

## Permissions

Put a guard on the route and nothing else has to check again.

- `{ project: true }` for `/projects/:project/...` gives `project` and `role`. People outside the organization get a 404. Members can only read, so everything but a `GET` needs an admin. `{ project: 'admin' }` also keeps members from reading, for things such as API keys.
- `{ organization: 'member' }`, `'admin'` or `'owner'` for `/organizations/:organization/...` gives `organizationId` and `role`. It means at least that role.
- `{ operator: true }` is for settings of the whole instance. Never use it to open the data of an organization.
- `{ installer: true }` is `operator`, but lets everyone in while there is no account yet. Only starting an import uses it.
- `{ atMost: 20 }` limits how often one IP address can call a route in a minute. It is for routes that send a message, or check a password or a code. To count by something else, such as the person, use `createLimit` from `limit.ts`. It tells how long the wait is, and the error says so in its text and in `Retry-After`. The address is in a header that `http-server.ts` sets on every request. Never read `X-Forwarded-For` yourself, because anyone can write it.
- `{ user: true }` is for what belongs to one person, such as their account and their AI assistants.
- The MCP server has no guards. Its tools find a project with `projectFor`, like the guard `project`, leave out organizations that the user didn't choose for the assistant, and only read. A tool that changes something would also have to check `isAtLeast(role, 'admin')`.
- A query that takes the id of something else, such as an issue or a rule, always filters by `project.id` as well.
- A `GET` must not send members a secret. Alerts, for example, only give them the name of a destination, and the list with the addresses is for admins.

Pages hide what a member cannot do. Wrap every button that changes something in `useCanEdit()` from `apps/web/src/lib/scope.ts`. The reasons are in [ADR 0027](decisions/0027-members-only-look.md).

Changing the slug of a project keeps the old one in `project.former_slugs`, so links in alerts, chats and the answers of assistants still lead to it. Nothing that apps send has the slug in it. `projectFor` in the API and `projectWithSlug` in the web app find a project the same way: the one that has the slug now goes first, among those the person can see. A new or imported project never gets a slug that another one had before, but people can give it one, and then the old links lead there.

## Add a settings section

1. Declare the setting in `packages/contracts` with its scope: `organization` when each team decides for itself, `instance` when every organization shares it. For example, `export const AiSetting = { scope: 'organization', key: 'ai', schema: z.object({ ... }) } as const`.
2. Write a module.
   - `organization`: at `/api/organizations/:organization/<name>` with the guard `{ organization: 'admin' }`. Read and write through `context.settings.of(organizationId)`.
   - `instance`: at `/api/settings/<name>` with the guard `{ operator: true }`. Read and write through `context.settings`.

   Both encrypt the whole value. `GET` never returns a secret. It says whether there is one, or returns it as empty text when there always is one. A secret left empty when saving keeps the old one, but only for the same destination.
3. Add a line to `apps/web/src/lib/settings-sections.ts` with `only: 'admin'` or `only: 'operator'`, and create `routes/_app/settings.<name>.tsx` with `staticData: { worksWithoutData: true }`.
4. The worker reads the same value from `context.settings` in its `JobContext`. It gets `null` when nothing is set.

## What the receiver makes of OTLP

`apps/ingest/src/otlp` reads protobuf and JSON, plain or compressed with gzip, deflate or zstd. What it reads is not always what was sent.

| What was sent | What becomes of it |
| --- | --- |
| Text with a NUL or half of an emoji | `cleanText` in `packages/contracts` puts `U+FFFD` there, because PostgreSQL refuses both. `TextSchema` does the same for `POST /v1/deploys` |
| A text above 8,192 characters, a stack above 32,768, or a name that every row repeats, such as the service, above 256 | It is cut |
| A list or an object in an attribute | JSON |
| A span that starts or ends more than 7 days ago or an hour from now, or a log or data point from then | It is skipped, and the answer says how many were |
| More than 50,000 spans, exceptions, logs and data points in one request, or 1,000,000 parts of any kind | 413 for the whole request. SDKs send around 512 at once, and a Collector around 8,192. In a histogram, 40 buckets count as one more data point |
| A request that becomes more than 64 MB of rows, such as 50,000 data points with very long names | 413 for the whole request |
| An HTTP method that OpenTelemetry doesn't know, which the caller of an app can make up | `_OTHER`, in the attribute and in the name of the span. `http.request.method_original` is left out. SDKs of every version send what the caller wrote, so this has to happen here |
| A body, cookies, or a header whose name says that it holds a secret, in an attribute with the name that OpenTelemetry or `@elysiajs/opentelemetry` gives it | It is left out. Attributes that the app named itself are kept |
| A request while the [memory is full](sampling.md#the-memory-ceiling), or while its project holds more than its part | 503, before anything of it is read |

`routeOf` in `packages/core` names the route of a request from `http.route`. Without one it takes the path and puts `:id` in place of IDs. A 404 or 405 without `http.route` is an address that the app doesn't have, and all of those share the route `(no route)`, or a scanner would add hundreds. A 400 without `http.route` for a path that can't be decoded, such as `/orders/%ZZ`, belongs there too. Our SDKs send every route that they know, so for them it is the same with any status but 2xx, 304 and 5xx, and with 501. A login check in front of the router answers every address with 401. The trace still shows the path that was asked for.

## Write telemetry

`clickhouse.insert(table, rows, { token })`, or `insertLines` for rows that are JSON already. The same token means the same batch, which the database accepts once. Use it when a write may be retried. Without a token every call is a new batch.

## Rules for background jobs

- A job can run again without repeating its effect, because the worker may stop halfway.
- Do not keep a cursor on the time of the data. It would skip traces that arrive late or are sent afterwards. Read the recent window again and upsert.
- There is one worker, and a job never runs twice at the same time.
- A job throws when it doesn't work, and says in `takesMs` when a run may take longer than 3 minutes. From that, the scheduler knows when the job is late, and the pages say so. A run that takes 5 times as long hangs, and then the whole process ends so that Docker starts it again.
- A run that goes on while there is work, such as everything in `workThrough`, calls `doneUntil`. Otherwise it would look like one that hangs.
- A query of PostgreSQL ends after a minute. Only migrations have no limit.
- Work on every project, organization, rule or sample goes through `each`, so a problem with one is logged and doesn't stop the others. When it fails for every one of them, the job itself counts as failed. Work that waits for other people's servers goes through `workThrough`, so a slow one only holds up its own group.
- A sample that is still being filled is left out of grouping and detection by `projectsToWatch`. `prepare-samples` does both for it when all its data is there.
- An organization can only be deleted once it has no projects. The API answers 409 until then.
- Moving a project to another organization changes `project.organization_id` and its alert rules, in `moveAlerts`. Its slug and the hashes of its API keys are unique in the whole instance, so links and apps keep working. Everything about an organization, such as its usage, limit and AI key, is looked up through the projects it has now, so don't store the organization next to the data of a project. Alert rules do, because one can watch every project.
- Deleting a project only deletes it from PostgreSQL. The `remove-deleted-telemetry` job deletes the telemetry within about ten minutes, because the app may keep sending for a while.
- A job that waits a long time passes `context.signal` to whatever it waits for. Otherwise `worker` cannot stop in the time Docker gives it.
- An error has any number of fingerprints, and `error_fingerprint` leads each of them to its issue. Whoever looks for an error in ClickHouse uses all of them with `isOneOf`, and whoever has a fingerprint looks for its issue there and not in `issue.fingerprint`.
- A change that gives the same errors other fingerprints needs the next `GROUPING_METHOD`. Without it, every known error opens again after the update.
- One call of `saveIssues` never has the same project and fingerprint twice. PostgreSQL would reject the whole batch.

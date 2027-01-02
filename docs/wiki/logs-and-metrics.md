# Logs and metrics

A trace shows which step of a request failed. Its logs say what the app wrote about it, and metrics say what no single request can, such as a process that runs out of memory. [ADR 0031](decisions/0031-keep-every-log-and-metric.md) has the reasons for how they are stored, and [How they lead to each other](#how-they-lead-to-each-other) says how to get from one to the next.

## What an app sends

Every app with the SDK sends these without any setup. This is what the SDK for JavaScript does, on Bun and on Node.js. [The other languages](#go-python-java-php-and-net) send the same with other names where the runtime is different.

| What | How it is seen | Code |
| --- | --- | --- |
| `console` | Its methods are wrapped. The terminal shows the same as before | `packages/sdk/src/loggers.ts` |
| pino 9.10 or later | pino reports its lines on a `diagnostics_channel`, after its own `redact` | `packages/sdk/src/loggers.ts` |
| The logger of NestJS | Wrapped where it prints, after the levels that are turned off were left out | `packages/sdk-nestjs/src/logger.ts` |
| Memory, processor use, event loop delay | Measured in every process, every 30 seconds | `packages/sdk/src/runtime-metrics.ts` |
| [Garbage collection](#garbage-collection) | The runtime reports every collection | `packages/sdk/src/garbage-collection.ts` |
| [Database connections](#database-connections) | The pool of each driver is looked at every second | `packages/sdk/src/pools.ts` |

- Any other logger sends its lines through its own OpenTelemetry transport, such as `@opentelemetry/winston-transport`. The SDK has already set up where they go, unless the app has [an OpenTelemetry of its own](adapters.md#apps-with-their-own-opentelemetry)
- One line often passes through several loggers, such as NestJS on top of `console`. Only the outermost one sends it, with its own name and level
- A line written during a request has the ID of the step that wrote it, and that step is sent even when it was too short to be sent otherwise
- An error in a line is sent as in a trace: its deepest cause, with the stack
- `logs: false` and `metrics: false` turn them off, and so do `OTEL_LOGS_EXPORTER=none` and `OTEL_METRICS_EXPORTER=none`
- An app with only standard OpenTelemetry can send both to the same address and key

An app adds its own numbers with three functions of the adapter.

```ts
import { counter, gauge, histogram } from '@vittas/elysia'

const ordersCreated = counter('orders.created')
ordersCreated.add(1, { plan: 'pro' })

const emailDuration = histogram('email.duration', { unit: 'ms' })
emailDuration.record(elapsed)

gauge('queue.length', () => queue.length)
```

They work before the SDK has started, which the functions of OpenTelemetry don't. Without an API key they do nothing.

What is counted or timed in a request [leads to that request](#how-they-lead-to-each-other), without anything more to write.

### Garbage collection

`v8js.gc.duration` is a histogram with one measurement for each collection, split by kind. A minor one is frequent and short, and a major one goes through all memory. An app that runs short of memory spends more and more time on the major ones.

Node.js reports collections to a `PerformanceObserver`. Bun has `v8.GCProfiler` instead, since version 1.4, and older ones send nothing about it. Bun does part of the work next to the app, so there the number is how long the collection took, and the app stood still for less than that.

### Database connections

A query that waits for a free connection looks slow in a trace, although the database never saw it. Two gauges tell the difference, with the name of the pool.

| Metric | What it counts |
| --- | --- |
| `db.client.connection.count` with the state `used` | Connections that run a query or belong to a transaction |
| `db.client.connection.pending_requests` | Queries and transactions that wait for one |

- A pool is looked at every second, and the average since the last time is sent. Its peak would look like trouble after every short burst, and a look every 30 seconds would miss a rush of a few seconds
- A pool is found the first time it is used. An app that opens its own pool, or lets TypeORM or Drizzle do it, needs no setup

| Driver | How its pool is found | What counts as waiting |
| --- | --- | --- |
| `pg`, `pg-pool` | `connect` of the pool is wrapped | Its own queue |
| `mysql2` 3.20 or later | It reports each connection that it hands out on a `diagnostics_channel` | Its own queue |
| `postgres` 4 | It reports queries and transactions on a `diagnostics_channel`, and we count them | Everything without a connection, or behind another query on the same one |
| `Bun.sql` | Read from its adapter when a query starts | The same as for `postgres` |

The size of a pool is not sent, because `postgres` doesn't tell it.

### Go, Python, Java, PHP and .NET

| | Go | Python | Java | PHP | .NET |
| --- | --- | --- | --- | --- | --- |
| Loggers | `log`, `log/slog`, and the loggers of Echo and Fiber. zap, zerolog and logrus with `vittas.LogWriter` | `logging`, loguru and structlog. Lines that the settings of the app leave out are not sent | Logback and Log4j, so also SLF4J and `java.util.logging` | Every channel of Laravel, from its event | Everything over `ILogger`, with the levels of the app. Serilog too, when it was added before Vittas |
| Garbage collection | `go.gc.pause.duration`, how long the whole app stood still | `cpython.gc.duration`, split by `cpython.gc.generation`. The app stands still for all of it | `jvm.gc.duration`, split by `jvm.gc.action`. The part of a collection that runs next to the app is left out | `php.gc.duration`, all of one request together, since PHP 8.3 | `dotnet.gc.pause.time`, how long the whole app stood still |
| What makes requests wait | `go.schedule.duration.p99`, how long a goroutine that is ready waits for a processor, and `go.goroutine.count` | `asyncio.eventloop.delay.p99`, how late the event loop is, and `process.thread.count` | `jvm.thread.count` | `php.fpm.queue.length`, and `php.fpm.process.count`, split by `php.fpm.process.state`, [since PHP 8.4.28 and 8.5.13](sdk-php.md#what-is-not-measured-and-why) | `dotnet.thread_pool.queue.length`, the work that waits for a thread, and `dotnet.thread_pool.thread.count` |
| Memory | `process.memory.usage` is what Go got from the system and did not give back | `process.memory.usage` | `process.memory.usage`, and `jvm.memory.used` for the heap | `process.memory.usage` is what all processes of the pool hold, without what they share | `process.memory.usage`, and `dotnet.gc.last_collection.heap.size` for the heap |
| Pools | `database/sql`, pgx and go-redis, from their own statistics | SQLAlchemy, asyncpg and `psycopg_pool`, which Django can use too | HikariCP | PHP has none | Npgsql and MySqlConnector, from their own meters |

- The names and units come from the conventions of OpenTelemetry where they have one
- `vittas.Counter` and the others in Go, `counter` in Python and `Vittas.counter` in Java and .NET work before the SDK has started too
- Processor use means the same everywhere, which is what OpenTelemetry says about `process.cpu.utilization`: the processor time of the process, divided by the time that passed and by the number of processors that it may use. A container with a limit or a process that is bound to some processors may use fewer than the machine has. So 1 means that the process is short of them. One busy thread on 4 processors is 0.25. Of a limit such as 1.5, the SDKs for JavaScript, Python and PHP leave out the half, as Node.js does, and those for Go, Spring Boot and ASP.NET Core count it as a whole one, as Java and .NET do
- PHP starts from zero with every request, so it sends how much was added and never a total. One process of a pool measures the whole pool every 30 seconds

### Secrets

Logs are text that people wrote for themselves, so a list of what may be sent, as in traces, is not possible. `packages/sdk/src/secrets.ts`, `internal/clean/secrets.go`, `_core/clean.py`, `Secrets.java`, `Secrets.php` and `Secrets.cs` take out whatever is named like a secret, such as `password`, `token` or `authorization`, in the text, in attributes and in addresses such as `postgres://user:password@db`. It cannot know a secret that has another name. Two things are hidden whatever they are called: JSON Web Tokens, and the user in an address.

All of them follow the same examples in [`sdks/cleaning.json`](../../sdks/cleaning.json), which also say what has to stay readable, such as "The access key is missing" or `left-pad@1.3.0`. A new rule starts there. Its list `repeated` has pieces of text that each SDK has to clean in linear time when they come 1 MB long, because a caller can write into errors and logs.

Databases and ORMs write the row that they refused into their errors, and many apps log only that text, such as `logger.error(error.message)`. So lines at level `error` and above are cleaned like the message of an error, with everything that belongs to them. In JavaScript, Go, PHP and .NET, so are lines at other levels that have the error with them. In Python and Java, so are the lines of libraries. All other lines stay as the app wrote them.

An email in an error becomes `?`, also in those lines. An app can write an address on purpose, as in "Contact support@shop.com", and it is lost too. It is hidden anyway, because the SDK cannot tell that address from one of a customer, mail servers and databases put the ones of customers into their errors, and no error needs it to be understood. At other levels an address stays, because there the app chose to write it.

## How they lead to each other

Everything that was written, thrown or measured in a request has its trace ID, so each one is a click away from the others. [ADR 0038](decisions/0038-link-metrics-with-exemplars.md) has the reasons for the part about metrics.

| From | To | How they are connected |
| --- | --- | --- |
| A log | Its request, at the step that wrote it | `trace_id` and `span_id` of the log |
| A log | The error of that request. One in the same step comes first | `exceptions` with the same `trace_id` |
| An error | Its latest requests, and the logs of the last one | `trace_id` of the exception |
| An error outside a request | All logs around that time | The time |
| A trace | Its logs and errors, and each step has its own | `trace_id` and `span_id` |
| A trace | What its code counted or timed | The exemplars of `metric_points` |
| A trace | How the processes that handled it did, next to what is usual | `instance` of `requests` and `metric_points`, and the time |
| A counter or a histogram | The requests behind it | The exemplars of `metric_points` |

A point of a metric is a total over many requests, so it has no trace ID of its own. OpenTelemetry has **exemplars** for that: a few single measurements that go along with a point, each with its value, trace ID and span ID.

- For each series, the SDKs for JavaScript, PHP and .NET keep the 4 highest measurements since they last sent metrics, because people look for the request behind a high value. OpenTelemetry for JavaScript has no exemplars, so `packages/sdk/src/exemplars.ts` adds them. In Go, Python and Java they come from OpenTelemetry itself, which decides which ones it keeps. In Python it would keep one for each counter, so the SDK asks for 4
- A step that measured something is always sent, however short it was, as for a log
- A gauge has none. It is read on a timer, and the request that changed it last didn't cause it. The process is what connects it to a request: `service.instance.id` has to be the same on traces, logs and metrics. Without it, a trace doesn't show how its process did
- The value of a process next to a trace is the highest one while the request ran. Most requests are over before the next reading, and then it is that next one. "Usually" is the median of the service in the 24 hours before. Twice as much stands out in yellow, but only when it is also at least 10 ms, 50 MB, 5% or 1 more, because twice a tiny value explains nothing
- Each metric has one line there, because plain OpenTelemetry sends dozens of values for the parts of the heap. The parts of an amount are added up, and of a gauge only the highest is shown, with its name
- A whole trace ID in the search of the Logs page finds the logs of that request

## What the receiver does

- `POST /v1/logs` and `POST /v1/metrics` work like `/v1/traces`: [what they accept](contracts.md#what-the-receiver-makes-of-otlp), the key and the [memory ceiling](sampling.md#resilience) are the same, and a batch that is sent twice counts once
- Both are written right away and never sampled
- A log without a severity number gets its level from the name of the severity, such as `WARNING`, `CRITICAL` or `NOTICE`, and is `info` without either
- A sum that can go down, such as open connections, is stored as an amount. OpenTelemetry says with it that the parts add up, which it never says about a gauge. When it comes as a delta, only the change is known and not the amount, so it is rejected and the answer asks for cumulative temporality. The SDKs of OpenTelemetry never send it that way by themselves
- A point keeps the name and version of the library that measured it, because two libraries can use the same name for a metric
- An exemplar without a trace ID leads nowhere, so it is left out, and so are those of a gauge or an amount. IDs in JSON are hex, as OTLP says
- Exponential histograms are merged to a scale of at most 3, because an app changes the width of its buckets while it runs. A summary only keeps its average

## How a metric becomes a number

| Kind | One number over a period |
| --- | --- |
| Gauge | The average of the points |
| Amount | The average over time of a process, with its parts added up, such as the open connections of all its pools |
| Counter | How much it grew, over every process |
| Histogram | A percentile from its buckets, `quantileOf` in `packages/core/src/metric.ts` |

`talliesOf` in `apps/web/src/server/queries/metrics.ts` does this for the list, the page of one metric and the panel of a service.

- A total is compared with the point before it in the same series. A series is what one library counts in one process with one set of attributes since it started, so nothing is added up twice
- A total that is lower than the one before means that the process started counting again, and all of it is new
- The query looks 5 minutes further back than the range, to find the point before the first one. A series without one is new when its library sent anything in those minutes, because an app sends all its totals every time. Otherwise its first total says nothing about when it grew, so it is not counted
- Bars are never shorter than a minute, because most apps report once or twice a minute

## On the pages

- **Logs** searches the text, the level and the service, or finds a whole trace ID. The bars above the list count what the search finds, and choosing one shows that period
- A line opens to its attributes and error, and leads to its request, at the step that wrote it, and to the error of that request. If sampling dropped the steps, the request is still there
- **A trace** has its logs below the timeline, with the time since the request started, then what its code measured and how its processes did. Each step shows its own logs and measurements
- **Metrics** has a card for each metric with its number and trend, up to 500 by name, and says how many more there are. The cards are grouped by service, and also by environment while the page shows all of them. What an app counts itself comes first, and so does its service. The trend of a counter leaves out the period that has only just begun, because it would look like a fall. The page of one shows it over time next to the deploys, split by service, process or attribute into at most 5 lines. Below are the 10 requests with the highest values of a histogram, or the latest ones of a counter
- **The panel of a service** on the map shows everything that its process measured about itself
- **[AI assistants](assistants.md)** read both with `search_logs`, `list_metrics` and `get_metric`, and get the logs and measurements of a request with its trace
- **[Usage](usage.md)** says how much space they take

Pages name metrics by `name` and format them by `unit`, in `apps/web/src/lib/metrics.ts`. A new metric needs no change. Only those in `RUNTIME_METRICS`, `GO_METRICS`, `PYTHON_METRICS`, `JVM_METRICS`, `PHP_METRICS` and `DOTNET_METRICS`, which the SDKs report, have a title there.

## Limits

- Text search reads every line of the period. 20 million lines take 1.5 seconds
- Issues, alert rules and AI explanations come from traces and don't use logs or metrics yet
- Exemplars are a sample. When a counter or histogram is used more than a few times between two reports, some requests don't show that they used it
- An app that sends exemplars but drops its traces has nothing to lead to, so they are not shown
- The event loop is checked every 20 ms, so a short delay between two checks goes unseen
- `db.client.connection.count` is only the busy connections when the app uses our SDK. Other instrumentations send the idle ones under the same name, so split it by state
- Some libraries send parts that add up as a gauge, such as `v8js.memory.heap.used` of `@opentelemetry/instrumentation-runtime-node`, which has one value for each part of the memory. Its number is their average, so split it by `v8js.heap.space.name`
- `postgres` only tells the database and not the server, so two servers with the same database name share one line

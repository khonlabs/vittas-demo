# Logs and metrics

A trace shows which step of a request failed. Its logs say what the app wrote about it, and metrics say what no single request can, such as a process that runs out of memory. [ADR 0031](decisions/0031-keep-every-log-and-metric.md) has the reasons for how they are stored.

## What an app sends

Every app with the SDK sends these without any setup. This is what the SDK for JavaScript does, on Bun and on Node.js. [Go, Java and PHP](#go-java-and-php) send the same with other names where the runtime is different.

| What | How it is seen | Code |
| --- | --- | --- |
| `console` | Its methods are wrapped. The terminal shows the same as before | `packages/sdk/src/loggers.ts` |
| pino 9.10 or later | pino reports its lines on a `diagnostics_channel`, after its own `redact` | `packages/sdk/src/loggers.ts` |
| The logger of NestJS | Wrapped where it prints, after the levels that are turned off were left out | `packages/sdk-nestjs/src/logger.ts` |
| Memory, processor use, event loop delay | Measured in every process, every 30 seconds | `packages/sdk/src/runtime-metrics.ts` |
| [Garbage collection](#garbage-collection) | The runtime reports every collection | `packages/sdk/src/garbage-collection.ts` |
| [Database connections](#database-connections) | The pool of each driver is looked at every second | `packages/sdk/src/pools.ts` |

- Any other logger sends its lines through its own OpenTelemetry transport, such as `@opentelemetry/winston-transport`. The SDK has already set up where they go
- One line often passes through several loggers, such as NestJS on top of `console`. Only the outermost one sends it, with its own name and level
- A line written during a request has the ID of the step that wrote it, and that step is sent even when it was too short to be sent otherwise
- An error in a line is sent as in a trace: its deepest cause, with the stack
- `logs: false` and `metrics: false` turn them off, and so do `OTEL_LOGS_EXPORTER=none` and `OTEL_METRICS_EXPORTER=none`
- An app with only standard OpenTelemetry can send both to the same address and key

An app adds its own numbers with three functions of the adapter.

```ts
import { counter, gauge, histogram } from '@vitthas/elysia'

const ordersCreated = counter('orders.created')
ordersCreated.add(1, { plan: 'pro' })

const emailDuration = histogram('email.duration', { unit: 'ms' })
emailDuration.record(elapsed)

gauge('queue.length', () => queue.length)
```

They work before the SDK has started, which the functions of OpenTelemetry don't. Without an API key they do nothing.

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

### Go, Java and PHP

| | Go | Java | PHP |
| --- | --- | --- | --- |
| Loggers | `log`, `log/slog`, and the loggers of Echo and Fiber. zap, zerolog and logrus with `vitthas.LogWriter` | Logback and Log4j, so also SLF4J and `java.util.logging` | Every channel of Laravel, from its event |
| Garbage collection | `go.gc.pause.duration`, how long the whole app stood still | `jvm.gc.duration`, split by `jvm.gc.action`. The part of a collection that runs next to the app is left out | `php.gc.duration`, all of one request together, since PHP 8.3 |
| What makes requests wait | `go.schedule.duration.p99`, how long a goroutine that is ready waits for a processor, and `go.goroutine.count` | `jvm.thread.count` | `php.fpm.queue.length`, and `php.fpm.process.count`, split by `php.fpm.process.state` |
| Memory | `process.memory.usage` is what Go got from the system and did not give back | `process.memory.usage`, and `jvm.memory.used` for the heap | `process.memory.usage` is what all processes of the pool hold, without what they share |
| Pools | `database/sql`, pgx and go-redis, from their own statistics | HikariCP | PHP has none |

- The names and units come from the conventions of OpenTelemetry where they have one
- `vitthas.Counter` and the others in Go, and `Vitthas.counter` in Java, work before the SDK has started too
- PHP starts from zero with every request, so it sends how much was added and never a total. One process of a pool measures the whole pool every 30 seconds

### Secrets

Logs are text that people wrote for themselves, so a list of what may be sent, as in traces, is not possible. `packages/sdk/src/secrets.ts`, `internal/clean/secrets.go`, `Secrets.java` and `Secrets.php` take out whatever is named like a secret, such as `password`, `token` or `authorization`, in the text, in attributes and in addresses such as `postgres://user:password@db`. It cannot know a secret that has another name.

## What the receiver does

- `POST /v1/logs` and `POST /v1/metrics` work like `/v1/traces`: protobuf or JSON, compressed or not, the same key, the same [memory ceiling](sampling.md#resilience), and a batch that is sent twice counts once
- Both are written right away and never sampled
- A log without a severity number gets its level from the name of the severity, and is `info` without either
- A sum that can go down, such as open connections, is stored as a gauge
- Exponential histograms are merged to a scale of at most 3, because an app changes the width of its buckets while it runs. A summary only keeps its average
- Lines and points older than 7 days or more than an hour in the future are refused, as in traces

## How a metric becomes a number

| Kind | One number over a period |
| --- | --- |
| Gauge | The average of the points |
| Counter | How much it grew, over every process |
| Histogram | A percentile from its buckets, `quantileOf` in `packages/core/src/metric.ts` |

`talliesOf` in `apps/web/src/server/queries/metrics.ts` does this for the list, the page of one metric and the panel of a service.

- A total is compared with the point before it in the same series. A series is one process with one set of attributes since it started, so nothing is added up twice
- A total that is lower than the one before means that the process started counting again, and all of it is new
- The first total of a process that was already running says nothing about when it grew, so it is not counted. The query looks 5 minutes back to find the point before
- Bars are never shorter than a minute, because most apps report once or twice a minute

## On the pages

- **Logs** searches the text, the level and the service. The bars above the list count what the search finds, and choosing one shows that period
- A line opens to its attributes and error, and leads to its request, at the step that wrote it. If sampling dropped the steps, the request is still there
- **A trace** has its logs below the timeline, with the time since the request started, and each step shows its own
- **Metrics** lists every metric with its trend. The page of one shows it over time next to the deploys, split by service, process or attribute into at most 5 lines
- **The panel of a service** on the map shows everything that its process measured about itself
- **[AI assistants](assistants.md)** read both with `search_logs`, `list_metrics` and `get_metric`, and get the logs of a request with its trace
- **[Usage](usage.md)** says how much space they take

Pages name metrics by `name` and format them by `unit`, in `apps/web/src/lib/metrics.ts`. A new metric needs no change. Only those in `RUNTIME_METRICS`, `GO_METRICS`, `JVM_METRICS` and `PHP_METRICS`, which the SDKs report, have a title there.

## Limits

- Text search reads every line of the period. 20 million lines take 1.5 seconds
- Issues, alert rules and AI explanations come from traces and don't use logs or metrics yet
- The event loop is checked every 20 ms, so a short delay between two checks goes unseen
- The average of `db.client.connection.count` is only the busy connections when the app uses our SDK. Other instrumentations send the idle ones under the same name, so split it by state
- `postgres` only tells the database and not the server, so two servers with the same database name share one line

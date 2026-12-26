# Logs and metrics

A trace shows which step of a request failed. Its logs say what the app wrote about it, and metrics say what no single request can, such as a process that runs out of memory. [ADR 0031](decisions/0031-keep-every-log-and-metric.md) has the reasons for how they are stored.

## What an app sends

Every app with the SDK sends these without any setup, on Bun and on Node.js.

| What | How it is seen | Code |
| --- | --- | --- |
| `console` | Its methods are wrapped. The terminal shows the same as before | `packages/sdk/src/loggers.ts` |
| pino 9.10 or later | pino reports its lines on a `diagnostics_channel`, after its own `redact` | `packages/sdk/src/loggers.ts` |
| The logger of NestJS | Wrapped where it prints, after the levels that are turned off were left out | `packages/sdk-nestjs/src/logger.ts` |
| Memory, processor use, event loop delay | Measured in every process, every 30 seconds | `packages/sdk/src/runtime-metrics.ts` |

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

### Secrets

Logs are text that people wrote for themselves, so a list of what may be sent, as in traces, is not possible. `packages/sdk/src/secrets.ts` takes out whatever is named like a secret, such as `password`, `token` or `authorization`, in the text, in attributes and in addresses such as `postgres://user:password@db`. It cannot know a secret that has another name.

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
- **The panel of a service** on the map shows its memory, processor use and event loop delay
- **[AI assistants](assistants.md)** read both with `search_logs`, `list_metrics` and `get_metric`, and get the logs of a request with its trace
- **[Usage](usage.md)** says how much space they take

Pages name metrics by `name` and format them by `unit`, in `apps/web/src/lib/metrics.ts`. A new metric needs no change. Only the three that every process reports have a title there.

## Limits

- Text search reads every line of the period. 20 million lines take 1.5 seconds
- Issues, alert rules and AI explanations come from traces and don't use logs or metrics yet
- The event loop is checked every 20 ms, so a short delay between two checks goes unseen

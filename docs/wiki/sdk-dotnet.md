# The SDK for .NET

`sdks/dotnet` is a package for ASP.NET Core on .NET 10 and later. It has what `packages/sdk` and `packages/sdk-nestjs` have for NestJS, with the same attributes and the same rules. [Framework adapters](adapters.md) explains those, and this page has what is different in .NET. How to use it is in its [README](../../sdks/dotnet/README.md).

| Folder in `src` | Job |
| --- | --- |
| `Core` | Requests and jobs with their steps, errors and their causes. Knows nothing about ASP.NET Core |
| `Clean` | Removes personal data, by [the list](../../sdks/cleaning.json) that the SDKs of all languages follow |
| `Send` | Reads the settings, finds the version, writes OTLP and keeps what waits |
| `Web` | Requests, middleware, endpoints, controllers and filters, SignalR, gRPC |
| `GraphQL` | Operations, resolvers and DataLoaders of Hot Chocolate |
| `Libraries` | What databases, queues and `HttpClient` tell about themselves |
| `Services` | Puts something around a service that the app has added |
| `Logs`, `Metrics` | The log of the app, the process and its pools, the app's own numbers |

`Vittas`, `VittasOptions` and the extensions `AddVittas` and `TraceWithVittas` are all that an app may call. Everything else is `internal`.

## How it works

[ADR 0055](decisions/0055-the-dotnet-sdk-sends-by-itself.md) has the reasons why it does without OpenTelemetry.

- **.NET tells about most work by itself.** `DiagnosticListener`, `ActivitySource` and `Meter` are part of it, and ASP.NET Core, EF Core, `HttpClient`, Npgsql, MySqlConnector, SqlClient, MongoDB, RabbitMQ, MassTransit and Quartz all use them. The SDK only listens, so the app has the same objects as before
- **It has a place of its own**, an `AsyncLocal`, and doesn't use `Activity.Current`. When it is the only one who listens to a library, it takes the activity that .NET made for it away again, so the app sees what it would see without the SDK. Jobs keep theirs when the app has no OpenTelemetry, because libraries that send messages go on with the trace of `Activity.Current`
- **What a request or job leaves behind belongs to it when it starts within 5 seconds of its end**, or within 10 minutes inside of a step that is still going on. That is [the rule of every SDK](adapters.md#steps). A loop that polls keeps the place of the request that started it, and would be a part of it for as long as the app runs. `Place.Step` decides this, the one place where everything asks where it belongs, by the rule in `Entry`
- **The app's own OpenTelemetry decides what others are told.** The SDK knows that it is there by the loaded assembly `OpenTelemetry`, and that it decided about an activity by the name of its source. Then the SDK changes no activity and no header that it wrote. Otherwise the flag of `traceparent` that came in goes on, and it is `01` when the trace starts here. The SDK records everything either way, and says in `Span.flags` whether the parent was in another process
- **Middleware is wrapped while the app builds its pipeline.** An `IStartupFilter` stands around the `IApplicationBuilder` and sees each `Use`. A middleware has a step before `next()` and, when it did something then, one after it
- **Filters and actions of MVC** come from the events of ASP.NET Core. Endpoints of minimal APIs are measured around the endpoint that routing chose
- **Services need one line.** The container can hand out something else for an interface, but not notice when code casts it back. Then the app would break, so the app has to ask for it with `TraceWithVittas`
- **Hot Chocolate tells whoever has a class made from its own.** An app may have any version of it or none, so the SDK cannot have such a class. It makes one while the app starts, which only passes on what it hears, and leaves out an event that a version does not have. An error filter that changes nothing comes before those of the app, because they may hide what went wrong
- **A WebSocket needs nothing of its own.** ASP.NET Core is done with its request when it is closed. A hub of SignalR has a request without work, because each message is a job. Where the caller has no better connection than long polling, nothing in the answer says that it waited, so that request ends when the hub gets it
- **The host keeps some failures to itself**, and only writes them into its log: a `BackgroundService` that threw, which stops the app or ends alone, and an app that could not start. `FrameworkLog` reads both there and sends them as errors that nobody caught. When the host throws the same exception at the end, it is not told again
- **What failed is told once**, at the deepest step. An exception that wraps another one is the same event. What says the most counts, such as `Failed to connect to db:5432` and not `Connection refused` inside of it
- **An app that writes its log with Serilog** has no place for other providers. `AddVittas` puts something around the factory of Serilog, and says so on the console when Serilog was added after it
- **Data waits in three lanes**, one for each kind, with a limit of 16 MB for what is packed, and of 8,192 items or 32 million letters for what is not. A batch has at most 4 MB before it is compressed, and goes in halves when it has more. A batch goes again until Vittas has taken it. The app never waits, apart from two seconds when it ends
- **A refusal is said once for each status**, such as 413 for a body that is too large. It is about one batch, and the next one can be fine, so an app would say it again after every success. Nothing says that sending works again after it, because it always did. The same goes for [Go](sdk-go.md#sending)
- **Everything that the app or .NET calls goes through `Safely`**, which turns a mistake of the SDK into one warning

## What is proven, and what is tested

The three parts in which threads meet are written down as models in TLA+, in `sdks/dotnet/formal`. `check.sh` goes through **every** order in which their steps can happen, about 650,000 states, and shows that these always hold:

| Model | What it is | What always holds |
| --- | --- | --- |
| `Steps.tla` | Steps of a request that begin, end and fail on several threads | No step is sent twice. Each is sent as soon as it has ended and its failure is decided, never before and never without the steps around it. When the request is over, every failure gets decided |
| `Lane.tla` | What waits to be sent | Nothing arrives twice or before something older. Every item has arrived, is on its way or is known to be lost, and people are told how many there was no room for. Memory stays below the limit |
| `Pipeline.tla` | The threads that pack, send and flush, and how they wake each other | No thread sleeps while there is work for it. An app that ends does not wait forever. When Vittas is back for good, everything that waited gets there |

A model is not the code. `ModelTests` closes that gap for the first two: it takes each of the 64,000 transitions between the states of the models, does the same with the real classes, and compares every field. `Pipeline.tla` is not compared like this. `SendingTests` runs the real one against a receiver that breaks in many ways.

A proof covers a limited size, such as four steps in a request or five items in a lane. Everything about ASP.NET Core and the libraries is tested, not proven: about 370 tests with the real ones, on .NET 10 and 11. `SameAnswerTests` compares every kind of answer with and without the SDK, and `CompiledAppTests` compiles an app ahead of time and asks it.

Seven other apps were built outside the repository on 2026-12-29, each run once with and once without the SDK: a shop, gRPC with SignalR, Blazor and YARP, raw HTTP on Kestrel, every database, every queue and schedule, GraphQL, and Native AOT. Their answers and rows were the same, apart from what .NET itself puts in at random and the flag of `traceparent`.

When you change `Step`, `Lane` or `Pipeline`, change the model first, run `check.sh`, then the tests.

## Overhead

One run by hand on 4 shared cores, with .NET 11, PostgreSQL on the same machine and 4 callers at once, twice each with the same result within 0.05 ms:

| Request | CPU without | CPU with the SDK |
| --- | --- | --- |
| A health check with one query | 1.4 ms | 1.8 ms |
| A controller, a service, a guard with a token and 21 queries | 3.7 ms | 5.7 ms |

So it is about 0.3 ms for a request and 0.1 ms for each query. The app held 35 MB more memory. Under 11,500 requests a second for 8 seconds, `LoadTests` lost none.

`eval:overhead` does not include .NET yet, so these are not numbers for the thesis.

## What is not measured, and why

- **Branches made with `Map` and `UseWhen`** are one step. They have a pipeline of their own, which ASP.NET Core builds without telling anyone
- **Filters of endpoints** in minimal APIs are part of the handler. ASP.NET Core makes one function of both
- **Endpoints with `ShortCircuit()`** run inside of the routing middleware, and their time is there
- **The fields that `AddValidation()` of .NET 10 rejects** in minimal APIs. The answer is written inside of a filter that nobody can see into
- **The pool of SqlClient**. Its counters are in an `EventSource` that costs time in every query
- **ADO.NET drivers without `ActivitySource` or EF Core**, such as the one of SQLite. Nothing tells about their commands
- **StackExchange.Redis** has to be told once for each connection, because it only tells whoever asked that connection
- **The step around a consumer of MassTransit** in an app with OpenTelemetry that does not listen to MassTransit. The SDK leaves activities alone there, because they are part of what the app sends
- **`TraceWithVittas` in an app that is compiled ahead of time.** The object around a service is a `DispatchProxy`, which needs a class that is made while the app runs
- **An exception that a queue library keeps to itself**, as Wolverine does. The message looks as if all went well, and the error is in the log
- **A task that nobody waited for** is only told about when .NET clears it from memory, which can be long after it failed, or never when the app ends before. Those of libraries are left out
- The rest is in the [README](../../sdks/dotnet/README.md#what-it-does-not-measure)

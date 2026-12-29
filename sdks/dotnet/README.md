# Vittas for ASP.NET Core

Sends every step of an [ASP.NET Core](https://dotnet.microsoft.com/apps/aspnet) app to Vittas: middleware, filters, model binding, controllers, minimal APIs, Razor Pages, SignalR, gRPC, GraphQL, services, database queries, messages and outgoing requests. Also sends its logs and metrics. Needs .NET 10 or later, and nothing else: the package has no dependencies.

Add one line, and the rest of your code stays as it is. The SDK reads the address and API key from the variables of the Connect page, also from a file `.env` next to your project. When something is missing, it says so once on the console, and your app runs as usual.

## Install

Your Vittas server is a source of NuGet packages. Put a `nuget.config` next to your project. The Connect page has it with the right address:

```xml
<configuration>
  <packageSources>
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
    <add key="vittas" value="http://localhost:4318/sdk/nuget/index.json" allowInsecureConnections="true" />
  </packageSources>
  <packageSourceMapping>
    <packageSource key="nuget.org">
      <package pattern="*" />
    </packageSource>
    <packageSource key="vittas">
      <package pattern="KhonLabs.Vittas.AspNetCore" />
    </packageSource>
  </packageSourceMapping>
</configuration>
```

```sh
dotnet add package KhonLabs.Vittas.AspNetCore --version 0.13.0
```

While you build an image, `localhost` is the image itself, so use `host.docker.internal` there, and copy `nuget.config` into the image before `dotnet restore`.

## Use

```csharp
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddVittas();
```

If you use Serilog, or another library that writes the log in place of ASP.NET Core, call `AddVittas` after it was added.

An app without a web server, such as a worker, is measured with the same line on `Host.CreateApplicationBuilder(args)`.

## Measure your services

With an interface, one line makes a step of every method. Write it after the service was added:

```csharp
builder.Services.AddScoped<IOrderService, OrderService>();
builder.Services.TraceWithVittas<IOrderService>();
```

The container makes the service the way it did before, with the same lifetime. `ValidateOnBuild` cannot look into it anymore, so a missing dependency shows up when someone first asks for the service.

Whoever asks for `IOrderService` then gets an object that has this interface and calls the service. Code that casts it to `OrderService` would fail, which is why the SDK does not do this by itself. Anywhere else, name the work where it matters:

```csharp
using KhonLabs;

var total = await Vittas.Trace("add up the order", () => AddUpAsync(order));
```

## Settings

The variables are enough. The same can be in `appsettings.json` under `Vittas`, or in code with `AddVittas(options => ...)`, which wins over all others:

| Setting | In place of | What it does |
| --- | --- | --- |
| `Endpoint` | `OTEL_EXPORTER_OTLP_ENDPOINT` | The address of the receiver |
| `ApiKey` | `OTEL_EXPORTER_OTLP_HEADERS` | The key of the project |
| `Service` | `OTEL_SERVICE_NAME` | The name of the service. Without both, it is the name of the project |
| `Version` | `OTEL_RESOURCE_ATTRIBUTES` | See [the version of your app](#the-version-of-your-app) |
| `Environment` | `OTEL_RESOURCE_ATTRIBUTES` | Without both, it is `ASPNETCORE_ENVIRONMENT` |
| `Logs` | `OTEL_LOGS_EXPORTER=none` | `false` sends no logs |
| `Metrics` | `OTEL_METRICS_EXPORTER=none` | `false` sends no metrics |
| `Layers` | | Says what a middleware or filter is, see below |
| `Sources` | | Names of an `ActivitySource` whose activities become steps |
| `Meters` | | Names of a `Meter` whose metrics are sent |
| | `OTEL_SDK_DISABLED=true` | Turns everything off |

A name such as `RequireUser` or `ApiKeyFilter` says that a middleware or filter is a guard. When the guess is wrong, say it yourself with `options.Layers["TenantFilter"] = "guard"`. The layers are `middleware`, `guard`, `pipe`, `handler` and `provider`.

## More than HTTP requests

| What | What you see |
| --- | --- |
| A message to a hub of SignalR | A trace for each one |
| gRPC | The status of the call decides whether it failed |
| GraphQL with Hot Chocolate 13 and later | The operation is the name of the request, such as `query Orders`. Its resolvers and DataLoaders are steps. An event of a subscription is a trace of its own |
| RabbitMQ, MassTransit and Quartz | A trace for each message or run. A message goes on with the trace of the request that sent it |
| `HttpClient`, also from `IHttpClientFactory` | A step for every request and every retry. The other service continues the trace |

A message that waited longer than a minute gets its own trace. The time and errors of a job count for the job alone, not for the request that sent it.

An error of GraphQL comes with status 200, so what a resolver threw decides whether the request failed. An error with a code of your own, such as `OUT_OF_STOCK`, is an answer for the caller and no failure. Codes that hide what went wrong, such as `INTERNAL_ERROR`, are one.

When model binding, data annotations or FluentValidation reject a request, the step says which fields were wrong and which rules they broke, such as `Lines.*.Quantity: Range`. What the caller sent never leaves the app.

## What the package cannot find by itself

```csharp
using KhonLabs;

// Commands of StackExchange.Redis. Call it once, where the app connects
var redis = Vittas.TraceRedis(await ConnectionMultiplexer.ConnectAsync("localhost"));

// Each round of a BackgroundService that wakes up from time to time, and not the loop around it
await Vittas.Job("clean up", () => CleanUpAsync(stoppingToken));

// An exception that your code catches and answers by itself
catch (PaymentFailedException error)
{
    Vittas.RecordError(error);
    return Results.StatusCode(502);
}
```

A job of another queue continues the trace of the request that sent it when the message carries `Vittas.Headers()`. With Kafka, where the value of a header is bytes:

```csharp
// Where you send it
foreach (var (name, value) in Vittas.Headers())
{
    message.Headers.Add(name, Encoding.UTF8.GetBytes(value));
}

// Where you handle it
var headers = message.Headers.Select(header => KeyValuePair.Create(header.Key, Encoding.UTF8.GetString(header.GetValueBytes() ?? [])));
await Vittas.Job("receipts", () => SendAsync(message), headers);
```

## Logs

What your app writes with `ILogger` shows up in Vittas, at the step of the request that wrote it. The levels in `Logging:LogLevel` hold for Vittas too, and `Logging:Vittas:LogLevel` sets them for Vittas alone. What you write with `Console.WriteLine` is no log.

With Serilog, its own `MinimumLevel` decides. Lines that you write with the static `Log.Information` instead of `ILogger` only reach Vittas with `AddSerilog(..., writeToProviders: true)`.

## Metrics

The memory and processor use of your app, how long .NET stopped it to free memory, its threads, the work that waits for one, and the connection pools of Npgsql and MySqlConnector are sent every 30 seconds. Add your own numbers to them:

```csharp
static readonly VittasCounter Orders = Vittas.Counter("orders.created", "{order}");
static readonly VittasHistogram Email = Vittas.Histogram("email.duration", "ms");

Orders.Add(1, ("plan", "pro"));
Email.Record(84);
Vittas.Gauge("queue.length", () => queue.Count);
```

What you send with a number, such as `plan`, splits it into one line for each value. Use only what has a few possible values, never the ID of a user or an order.

## The version of your app

Vittas compares requests before and after each deploy, so it has to know when the code is new. The SDK finds out by itself: the version is the commit that Coolify, Railway, Render or Heroku deployed, or the one that `dotnet build` wrote into your app. Without a commit it is an ID made from your compiled code and its libraries, such as `build a1b2c3d`.

This works in production or in a container, so what you change on your own machine is not a deploy. To name a version yourself, set `OTEL_RESOURCE_ATTRIBUTES=service.version=...` with every deploy.

## Databases it sees by itself

Npgsql, MySqlConnector, Microsoft.Data.SqlClient and the driver of MongoDB, and Entity Framework Core and Dapper on top of them. With Entity Framework Core also every other database, such as SQLite. Redis needs [one line](#what-the-package-cannot-find-by-itself).

## Apps with their own OpenTelemetry

The SDK works next to it. Yours gets the same data as before, and the other way around.

When your app calls another service, it says in the header `traceparent` whether that one should keep the trace. If your OpenTelemetry decided about the request, that is what the header says, and otherwise what came in with the request. Vittas gets every request either way.

`Activity.Current` is what it would be without the SDK, apart from two cases. When a reader of Npgsql was opened without `await` before your own activity started, closing it makes the one before yours the current one. .NET does that with everyone who listens. And in an app without OpenTelemetry, a `Vittas.Job` has an activity of its own, so that what it sends goes on with its trace.

## Native AOT

An app that is trimmed or compiled ahead of time works as well, and sends the same steps with three exceptions:

- `TraceWithVittas` does nothing, because it makes a class while the app runs. The SDK says so on the console. Use `Vittas.Trace` inside of the service
- Hot Chocolate, which is listened to with such a class too
- Work for `Vittas.Trace` that returns a `ValueTask` with a `struct` of your own is done without a step. Return a `Task` instead

## What it does not measure

- Services without an interface, unless you name their work with `Vittas.Trace`
- What runs inside of `app.Map("/path", branch => ...)` and `app.UseWhen(...)`. The branch is one step
- Filters of minimal APIs, made with `AddEndpointFilter`, apart from the handler. Their time is in it
- The names of fields that `AddValidation()` of .NET 10 rejects in a minimal API. The 400 is there
- The connection pool of SqlClient
- SQLite and other databases without Entity Framework Core. Their time shows up in the step that calls them
- MassTransit in an app that has its own OpenTelemetry without `AddSource("MassTransit")`. The message is there, and the step around the consumer is not
- The body of an answer that `HttpClient` gets. The step ends when its headers are there
- `SqlBulkCopy`, and what a handler of Rebus does. Put `Vittas.Job` around the work in the handler
- GraphQL with another server than Hot Chocolate. Each operation is a request to the same route

## Data it never collects

Bodies, headers, query strings, values in SQL and Redis keys never leave the app, unless your app writes them to its log. Databases repeat values in their errors, such as an email that is already taken. Those become `?`. IDs, keys and email addresses in a path become `:id`.

A log is sent the way your app wrote it. Values that are named like a password, token, cookie or key are replaced with `[Redacted]`, but the SDK cannot recognize other private data. Lines at level `Error` and `Critical` often repeat what a database said, so they are cleaned like the errors above. An email address in an error is always a `?`, also one that you wrote yourself, such as `Contact ?`, because the SDK cannot tell it from one of a customer.

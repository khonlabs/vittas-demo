# What each SDK can do

The project owner asked that every SDK can do at least what the one for NestJS did in version 0.6.0. This page is that comparison. Change it together with an SDK, and give a reason for whatever stays missing.

- **Yes** needs nothing in the app, apart from adding the SDK
- **One line** has to be written by the app, because the language or the framework gives no other way
- **No** has its reason [below](#what-is-missing-and-why)

Next.js has [a section of its own](#nextjs), because an app in it is not made of the same parts. The other frameworks for Node.js share `packages/sdk` with NestJS, so a difference there comes from the framework. [Framework adapters](adapters.md), [the SDK for Go](sdk-go.md), [the SDK for Python](sdk-python.md), [the SDK for Java](sdk-java.md) [the SDK for PHP](sdk-php.md) and [the SDK for .NET](sdk-dotnet.md) say how it works inside.

## Setup

| | NestJS 0.6.0 | Express, Fastify, Koa | Gin, chi, Gorilla Mux, Echo, Fiber, `net/http` | FastAPI, Django, Flask | Spring Boot | Laravel | ASP.NET Core |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Adding it | A module | `vittas(app)` | A call, or another way to make the app | `vittas(FastAPI())`, `vittas(Flask(__name__))`, or a line in `INSTALLED_APPS` | A dependency, no code | A package, no code | `AddVittas()` |
| `.env` and `OTEL_*` variables, or options in code | Yes | Yes | Yes | Yes | Yes, as properties | Yes, as `config/vittas.php` | Yes, also `appsettings.json` |
| Without a key: one warning, and the app runs unmeasured | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| In an app with its own OpenTelemetry | Runs beside it | Runs beside it | Runs beside it | Runs beside it | Runs beside it, also with the agent and Micrometer Tracing | Not possible | Runs beside it |
| Version from the commit, or from the code | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Machine, runtime and start of the process | Yes | Yes | Yes | Yes | Yes | Yes, without the start | Yes |

## Requests and their steps

| | NestJS 0.6.0 | Express, Fastify, Koa | Gin, chi, Gorilla Mux, Echo, Fiber, `net/http` | FastAPI, Django, Flask | Spring Boot | Laravel | ASP.NET Core |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Route pattern, status, address, size of both bodies | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Route pattern when a guard rejected the request | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Trace continues from and to other services | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Middleware | One step | Two steps in Koa, before and after the rest. One in Express and Fastify | Two steps. One line with `net/http` | Two steps | Two steps | Two steps | Two steps |
| Guards | Their own kind | By their name | By their name | By their name and `fastapi.security`. Permissions and decorators of Django, REST Framework and Ninja, and Flask-Login, are their own kind | By their name, and each filter of Spring Security | By their name | Authentication, authorization and authorization filters are their own kind. By their name for others |
| Interceptors | Yes | Hooks of Fastify | Not a part of the frameworks | Not a part of the frameworks | Yes | Not a part of the framework | Every kind of filter of MVC. Those of endpoints count as part of the handler |
| Reading and checking the body | Yes, by argument | Yes | Yes. chi has no such part, only its package `render`, and Gorilla Mux and `net/http` have none | Yes | Yes, by argument | Yes, by form request | Yes, all arguments together |
| Fields that were rejected, with the rule and never the value | Yes | Yes | Yes | Yes | Yes | Yes | Yes, also FluentValidation. Not for `AddValidation()` in minimal APIs |
| Handler, and who answered instead of it | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Services | Yes | One line for each service | One line for each function | Yes for what `Depends` gives in FastAPI. One line for each other class or function | Yes | Yes with a PHP extension, or one line for each piece of work | One line for each interface, or for each piece of work |
| Handlers of errors | Yes | Yes. Koa has none apart from middleware | Yes. Gin, chi, Gorilla Mux and `net/http` have none | Yes | Yes | No | Yes, as the middleware or filter that they are |
| Making the answer, such as JSON or a page | Yes | Yes | Yes. chi has no such part, only its package `render`, and Gorilla Mux and `net/http` have none | Yes | Yes | Views, with the queries in them, and sending a stream | Yes |
| Where a step comes from | The module | The path of the router, or the plugin | The package | The module | The package | The namespace | The namespace |

## TanStack Start

It uses the same `packages/sdk` as Express, Fastify and Koa, so what the tables say about logs, metrics, databases, queues, GraphQL and errors holds for it too. This is what differs.

| | TanStack Start |
| --- | --- |
| Adding it | `vittas(handler)` in `src/server.ts` |
| Middleware | Two steps, of every request, of a route and of a server function |
| Guards | By their name, also for `beforeLoad` |
| Handler | Loaders, server functions, server routes and drawing the page |
| Services | A server function that another one or a loader calls needs nothing. One line for each other service |
| Making the answer | The drawing of a page, with what it loads while it is sent |
| A failure although the status is 200 | Server functions, unless their validator refused the input, and parts of a page that fail while it is sent |
| Where a step comes from | The file of a server function |

## Beyond HTTP

| | NestJS 0.6.0 | Express, Fastify, Koa | Gin, chi, Gorilla Mux, Echo, Fiber, `net/http` | FastAPI, Django, Flask | Spring Boot | Laravel | ASP.NET Core |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GraphQL: each operation is a route, with its resolvers | Yes | One line | One line, with gqlgen | Yes, with Strawberry and Graphene | Yes | Yes with Lighthouse, and resolvers with the extension | Yes, with Hot Chocolate |
| When an answer that [stays open](adapters.md#answers-that-stay-open) began, and how long it was open | Yes | Yes | Yes | Yes | Yes, without GraphQL over a WebSocket and `@ServerEndpoint` | Yes, not in Octane with Swoole or RoadRunner | Yes |
| Messages of a WebSocket | Yes | One line | One line | Yes, also Channels, Flask-Sock and Flask-SocketIO | Yes, also STOMP | No | Yes, with SignalR |
| Queues that continue the trace | BullMQ | One line, with BullMQ | One line, with any queue that has headers | Celery. One line for any queue that has headers | Kafka and RabbitMQ | Every driver of Laravel. One line for others | RabbitMQ and MassTransit. One line for others |
| Schedules and events | Yes | One line | One line | Celery and the signals of Django. One line for others | Yes | Schedules and commands. Listeners with the extension | Quartz. One line for others |
| Work that goes on after the answer | Yes | Yes | One line | Yes | Yes | Yes | Yes |
| gRPC | Yes | Not a part of the frameworks | No | No | No | Not a part of the framework | Yes |

## Errors

| | NestJS 0.6.0 | Express, Fastify, Koa | Gin, chi, Gorilla Mux, Echo, Fiber, `net/http` | FastAPI, Django, Flask | Spring Boot | Laravel | ASP.NET Core |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Once, at the deepest step, with the root cause | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Behind a 4xx it is no failure | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| A failure although the status is 200, as in GraphQL | Yes | Yes | Yes | Yes | Yes | Yes, also what the app gives to `report()` | Yes for gRPC, and what the app gives to `Vittas.RecordError` |
| What ends the process, and why the app did not start | Yes, before it ends | Yes, before it ends | When the app starts again | Yes, before it ends. Also a thread or a task of asyncio that ends alone | Yes, before it ends | Yes, before it ends | Yes, before it ends |
| Grouped into issues by the place in the code | Yes | Yes | Yes | Yes | Yes | Yes | Yes |

## Databases, logs and metrics

| | NestJS 0.6.0 | Express, Fastify, Koa | Gin, chi, Gorilla Mux, Echo, Fiber, `net/http` | FastAPI, Django, Flask | Spring Boot | Laravel | ASP.NET Core |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SQL without its values | `pg`, `postgres`, `mysql2`, `Bun.sql` | The same | `database/sql` and pgx, one line | The ORM of Django, SQLAlchemy, asyncpg, psycopg 3 | Everything over JDBC | Everything over Eloquent and `DB` | Npgsql, MySqlConnector, SqlClient, and everything over EF Core |
| Redis, only the name of the command | `ioredis`, `redis`, `Bun.redis` | The same | go-redis, one line | `redis` | Lettuce | phpredis and Predis | StackExchange.Redis, one line |
| Waiting for a connection | Yes | Yes | With pgx. With `database/sql` only as a metric | Yes | Yes | Opening it, because PHP has no pools | Yes |
| Outgoing HTTP, with ids masked and no query string | Yes | Yes | Yes for the default client, one line for others | Yes, with httpx, requests, urllib3 and aiohttp | Yes for every client that is a bean | Yes for `Http`, one line for other clients of Guzzle | Yes for every `HttpClient` |
| Logs at the step that wrote them, without secrets | `console`, pino, the logger of NestJS | `console`, pino | `log`, `log/slog` as its `ReplaceAttr` left it, the logger of Echo and Fiber. One line for zap, zerolog and logrus | `logging`, loguru, structlog, every line that a handler of the app wrote | SLF4J with Logback or Log4j, `java.util.logging` | Every channel of Laravel | `ILogger`, also with Serilog |
| Memory, the share of the processors that the app can use, garbage collection | Yes | Yes | Yes | Yes | Yes, and the heap | Yes. Garbage collection since PHP 8.3 | Yes, and the heap |
| What makes everything wait | Event loop delay | Event loop delay | Scheduling delay and goroutines | Event loop delay and threads | Threads | Processes of PHP-FPM, and requests that wait for one, since PHP 8.4.28 and 8.5.13 | Threads, and work that waits for one |
| Database pools | Yes | Yes | Yes | Yes | HikariCP | PHP has none | Npgsql and MySqlConnector |
| The app's own counters, histograms and gauges | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| What is counted or timed leads to its request, since 0.8.0 | Yes | Yes | Yes | Yes | Yes | Yes | Yes |

## Sending, privacy and safety

These are the same in all of them, and tests prove each one with the real frameworks.

- Batches every second, compressed, with a limit on memory. The app never waits for them. PHP forgets everything after a request, so there it is one batch for each request, after the answer. One warning when the receiver stops answering, and one when it works again
- In JavaScript, Go, Python, Java and .NET, data waits while Vittas is away or busy, up to 16 MB of each kind, and arrives when it is back. PHP tries again only in a process that goes on after a request, with up to 8 MB of each kind. An answer of 404 counts as away in all of them, because proxies such as Traefik give it while the service behind them restarts
- What is still waiting is sent when the app stops. Go leaves signals to the app, so it needs `defer vittas.Flush()`
- Only attributes on a list are sent. Bodies, headers, query strings, values in SQL and Redis keys never are. IDs, keys and emails in a path become `:id`, and values that a database repeats in its errors become `?`
- Every app answers the same with and without the SDK, also for errors, streams, `HEAD` and unknown routes
- Steps go at most 100 deep, and those that take under 1 ms and say nothing are left out

## Next.js

It shares `packages/sdk` with the others, so everything about databases, logs, metrics, sending, privacy, queues and GraphQL is as in the column of Express, Fastify and Koa. What differs:

| | Next.js |
| --- | --- |
| Adding it | Two exports in `instrumentation.ts` |
| Route pattern | Yes, also when `proxy.ts` answered |
| Middleware and guards | `proxy.ts` is one step, because an app has only one |
| Reading and checking the body | No, a handler does that itself |
| Handler | Pages, route handlers, API routes, server actions, `getServerSideProps`, `getStaticProps` |
| Services | One line for each service |
| Work that goes on after the answer | `after()`, and pages that are made again |
| Errors | In the source and not in the build, with source maps |
| A failure although the status is 200 | Yes, for a part of a page that is streamed |

## What is missing, and why

**Every framework on JavaScript**

- Errors of a minified app have the file, line and function of the source only with [source maps](adapters.md#errors-of-a-built-app) next to the built files
- Work that begins more than 5 seconds after its request or job has ended belongs to nothing, because nobody can tell it from a timer that runs for as long as the app does. Work that began earlier and has a step, such as a method of a service, is followed for 10 minutes. Longer work is a job, and `traceJob` gives it a trace of its own
- On Bun, a request of Hono, Elysia or TanStack Start that is answered with a file ends when the handler returns, because Bun does not say when it has sent a file. Nothing of the app runs after that, but how long the download took is missing. When the file does not exist, Bun answers 404 by itself, and the request still counts as the 200 that the handler returned. Every other stream ends its request with its last part, on both runtimes

**TanStack Start**

- Middleware without a name is called after where it is, such as `request middleware`. The name of its variable is gone after the build, and a plugin for Vite that keeps it would be one more thing to set up
- The time of the browser, such as a loader that runs there when someone follows a link. The server functions that it calls are requests of their own
- Solid and Vue. Their pages are drawn by other libraries
- `pg` in an app that Nitro builds, without a line in `vite.config.ts` that leaves it out of the bundle
- React Server Components have no steps of their own. Start calls them experimental
- Cloudflare Workers, because the SDK needs `node:http`, files and timers that go on after an answer

**Express, Fastify and Koa**

- Services need `traceService`, because these frameworks have no container that makes them. The app creates its objects itself, and nothing sees it
- The rejected fields need the error of the validator to reach the framework. A function that catches it and answers itself hides the reason
- Functions joined with `koa-compose` are one step, because it only returns the joined one. A router inside is seen

**Next.js**

- The Edge runtime is not measured. It has no `node:http` and no sockets, so that would be another SDK
- Platforms that stop the app after each answer are not supported, because what was collected would never be sent
- The parts of a page are one step. Next.js has no span for a component, and wrapping components would change what React sees
- A server action is called `server action` when a form is sent without JavaScript, because its name is only in the body. Next.js 15.0 does not say at all when one runs
- Errors point to built files when the build has no source maps, which is the default of Next.js 15

**Go**

- Work that begins more than 5 seconds after its request or job has ended belongs to nothing, because nobody can tell it from a goroutine that runs for as long as the app does. Work that began earlier and has a step, such as `vittas.Go`, is followed for 10 minutes. Longer work is a job, and `vittas.RunJob` gives it a trace of its own
- Services need `vittas.Trace`, because Go can't wrap a method while the app runs. The alternatives were to rewrite the code during the build, which changes how every app is built, or to read the memory of the process from outside, which needs rights that a container doesn't have
- An error that nobody catches is sent by the next start, because Go runs nothing after such a panic. It is lost when the next start is in a new container without the folder of the old one, as in Kubernetes. What the app panics with inside `vittas.Go` and `vittas.RunJob` is sent right away
- An error has no stack of its own. It starts where the error was returned
- Echo 4 and Fiber 2 are not supported. Their types are different ones, so each would be one more adapter to keep, for a version that gets no new features. Echo 4 gets no more updates after 2026
- Middleware of `net/http` needs `vittashttp.Chain`, because an app joins it by calling one function with the other, and nothing can look into the result
- Templates in Gin and Echo, and the validator of Echo, need one line, because an app can ask for their type. See [The SDK for Go](sdk-go.md#frameworks)
- gRPC is a server of its own next to the web framework. `vittas.RunJob` in an interceptor measures it
- Go writes a crash to one file only. When the app calls `debug.SetCrashOutput` after the SDK, that error is not sent

**Python**

- Work that begins more than 5 seconds after its request or job has ended belongs to nothing, because nobody can tell it from a thread or timer that runs for as long as the app does. Work that began earlier and has a step, such as a function with `@trace`, is followed for 10 minutes. Longer work is a job, and `job` gives it a trace of its own
- Services in Django and Flask, and those that FastAPI does not get from `Depends`, need `@trace`, because the app makes them itself and nothing sees it. Python could tell about every call in the process, but that slows down all code
- WebSockets in Flask with other extensions than Flask-Sock and Flask-SocketIO, because Flask has none itself and each runs them in another way
- A task of Django that runs in another process has a trace of its own. Django stores the arguments of a task and has no place for anything else
- A method that calls itself, or that the app also keeps somewhere else, such as in a list of handlers, gets no step without `@trace`. Its time shows up in the step around it
- What a generator with `@trace` does, because it works while someone else reads from it
- gRPC, Kafka and RabbitMQ have many clients in Python, and none belongs to these frameworks. `job(..., headers=...)` measures them
- MongoDB, SQLAlchemy 1, and drivers such as psycopg2 and PyMySQL without an ORM. psycopg 3 and SQLAlchemy 2 are what new apps start with

**Java**

- Work that begins more than 5 seconds after its request or job has ended belongs to nothing, because nobody can tell it from a thread that runs for as long as the app does. Work that began earlier and has a step, such as a method of a service, is followed for 10 minutes. Longer work is a job, and `Vittas.job` gives it a trace of its own
- Requests to Spring WebFlux, for the reason in [the SDK for Java](sdk-java.md#what-is-not-measured-and-why)
- Methods that Spring can't replace: `final` ones and calls of a bean to itself. Beans whose class others could tell from the one in its place, by [these rules](sdk-java.md#what-must-not-change)
- Clients that the code makes itself, such as `RestClient.create()`, because no one tells Spring about them
- Work on threads with a `PriorityBlockingQueue`, which compares the tasks of the app with each other, so nothing can be put around them
- gRPC, MongoDB commands, Jedis and Kafka Streams. Repositories of Spring Data show up for any database, so the time in MongoDB has a name
- An exception in `submit` or a `CompletableFuture` that nobody asks for, because Java tells nobody about it
- A native image, because the SDK needs classes that are made at runtime

**PHP**

- Services need the PHP extension `opentelemetry`, or `Vittas::trace` around the work. PHP can't wrap a method while the app runs. A class that stands in for the service would break `final` classes and calls of a class to itself
- An app with its own OpenTelemetry sends with that alone. The SDK writes OTLP itself, because starting OpenTelemetry for every request takes several times as long as everything else it does. See [ADR 0041](decisions/0041-php-sdk-sends-by-itself.md)
- Handlers of exceptions are functions in a private list of Laravel, and nothing tells when one runs. The exception, its step and the answer are there
- Messages of a WebSocket go to Reverb, a server of its own next to the app
- When an app catches an exception of the database itself, only its general type is known, because Laravel has no event for a failed query
- With Apache's `mod_php`, the caller waits until the data is sent, because nothing there can end an answer before
- When the process started says nothing in PHP-FPM, where a pool of processes takes the requests and counts as one

**.NET**

- Work that begins more than 5 seconds after its request or job has ended belongs to nothing, because nobody can tell it from a loop that runs for as long as the app does. Work that began earlier and has a step, such as a method of a service, is followed for 10 minutes. Longer work is a job, and `Vittas.Job` gives it a trace of its own
- Services need `TraceWithVittas`, because the container can only hand out another object for an interface, and code that casts it to its class would break. Classes without an interface need `Vittas.Trace`
- GraphQL with another server than Hot Chocolate, such as GraphQL.NET. Its operations are requests to one route
- Branches made with `Map` and `UseWhen` are one step, and the fields that `AddValidation()` rejects in a minimal API are not known. See [the SDK for .NET](sdk-dotnet.md#what-is-not-measured-and-why)
- A task that failed and that nobody waited for shows up when .NET clears it from memory, which can be much later, or never when the app ends before
- StackExchange.Redis tells about commands only to whoever asked that connection, so the app has to hand it over
- The pool of SqlClient, and drivers such as the one of SQLite without EF Core
- With Native AOT everything but `TraceWithVittas` and Hot Chocolate, because nothing can make a class while the app runs

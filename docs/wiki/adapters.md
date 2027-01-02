# Framework adapters

Every framework gets an adapter of its own, now and later. It follows that one framework as closely as it can and shows as much as it can, instead of one shared adapter that treats all frameworks alike. When two goals conflict, the first one in this list wins. They come from the [project owner](../sources/2026-12-26-adapter-goals.md).

1. **Correct and safe.** The app answers the same as without the SDK, and the SDK never stops it
2. **Fast.** The SDK takes little CPU and memory. [Evaluation](evaluation.md#sdk-overhead) has the numbers
3. **Detailed.** Every step that helps to find a cause is there

An adapter gives spans three shared attributes. Everything else follows the OpenTelemetry semantic conventions. The pages don't know any framework by name, so a new framework needs no UI change.

| Attribute | Example | Meaning |
| --- | --- | --- |
| `fw.name` | `nestjs` | The framework ID. Unknown names are shown as sent |
| `fw.layer` | `guard` | The shared layer, one of `LAYERS` in `packages/semantics` |
| `fw.native` | `beforeHandle` | What the framework itself calls this step |

Four more are optional. `fw.module` is the module or plugin a step comes from, such as `OrdersModule`. `fw.invalid` lists the declared fields that failed validation and the rules they broke, such as `body.amount: isInt`, and never the value. `fw.uncaught` marks the span of an [error that nothing caught](#errors-that-end-the-app). `fw.answered_ms` says when an [answer that stays open](#answers-that-stay-open) began.

The SDK also sends logs and metrics, the same way for every framework. See [Logs and metrics](logs-and-metrics.md).

There is one SDK for each language, with the same attributes, limits and rules. This page has what they share and the one for JavaScript and TypeScript. [Go](sdk-go.md), [Python](sdk-python.md), [Java](sdk-java.md), [PHP](sdk-php.md) and [.NET](sdk-dotnet.md) have pages that say how those work inside. [What each SDK can do](sdk-capabilities.md) compares them, with the reasons for what is missing.

The names each framework uses are in `NATIVE` in `packages/semantics/src/frameworks.ts`, shown on the Connect page.

## Two levels of connecting

1. **With an adapter.** The app gets every step, including guards, pipes, providers and the time of each hook. The project owner chose [Elysia and NestJS](../sources/2026-12-25-adapter-scope.md), then [Hono](../sources/2026-12-26-hono-adapter.md), then [eight more](../sources/2026-12-26-more-frameworks.md), then [Laravel](../sources/2026-12-27-laravel-sdk.md), then [FastAPI and Django](../sources/2026-12-27-python-sdk.md), then [Next.js](../sources/2026-12-29-nextjs-sdk.md), [TanStack Start](../sources/2026-12-29-tanstack-start-sdk.md), [`net/http`](../sources/2026-12-29-net-http-sdk.md) and [Gorilla Mux](../sources/2026-12-29-gorilla-mux-sdk.md), then [Flask](../sources/2026-12-29-flask-sdk.md) and [ASP.NET Core](../sources/2026-12-29-dotnet-sdk.md)

   | Language | Frameworks |
   | --- | --- |
   | JavaScript and TypeScript | Elysia 1, NestJS 11 and 12, Hono 4 and 5, Express 4.17 and 5, Fastify 5, Koa 2.13 and 3, Next.js 15 and 16, TanStack Start 1.169 with React |
   | Go 1.26 | Gin 1.11, chi 5.2, Gorilla Mux 1.8, Echo 5.2, Fiber 3.6, and everything later with the same major version. Also `net/http` without a framework |
   | Python 3.11 | FastAPI 0.115, Django 5.2, Flask 3.0, and everything later. Django REST Framework 3.16, Django Ninja 1.4 and Channels 4.2 with Django |
   | Java 17 | Spring Boot 3.5 and 4 with Spring MVC |
   | PHP 8.2 | Laravel 12 and 13 |
   | .NET 10 | ASP.NET Core 10 and 11 |
2. **Without an adapter.** An app with standard OpenTelemetry gets the layers its instrumentation reports. `packages/core/src/infer-layer.ts` reads `express.type`, `fastify.type`, `nestjs.type`, `koa.type` and others

## Usage

```ts
// @vittas/elysia, before the first route
new Elysia().use(vittas())

// @vittas/nestjs, in the root module
@Module({ imports: [VittasModule.forRoot()] })

// @vittas/hono, @vittas/express, @vittas/fastify and @vittas/koa, where the app is made
const app = vittas(new Hono())

// @vittas/nextjs, in instrumentation.ts
export const { register, onRequestError } = vittas()

// @vittas/tanstack-start, in src/server.ts
export default vittas(handler)
```

```go
r := gin.Default()
vittasgin.Use(r)            // before the first route
r := vittaschi.NewRouter()  // in place of the function of the framework, as with Echo and Fiber
http.ListenAndServe(":3000", vittashttp.Handler(mux))
http.ListenAndServe(":3000", vittasmux.Handler(r))
```

```python
app = vittas(FastAPI())                 # from vittas.fastapi
app = vittas(Flask(__name__))           # from vittas.flask
INSTALLED_APPS = ["vittas.django", ...]  # in the settings of Django
```

```csharp
builder.Services.AddVittas();
```

Spring Boot and Laravel need nothing in the code, because the starter and the package set themselves up.

Nothing has to be passed in. The adapter reads the standard OpenTelemetry variables from `.env`, the same ones the Connect page gives to copy. The values that can be overridden are in `packages/sdk/src/options.ts`. Bun and Next.js read `.env` themselves, Node.js with `--env-file`, and the SDKs for the other languages read the variables of OpenTelemetry from it. Laravel reads it for the whole app.

### The version of the app

The SDK takes the first of these that it finds, so a deploy shows up without any setup. The reasons are in [ADR 0025](decisions/0025-version-from-the-code.md).

1. `version` or `service.version`, when the app sets it
2. The commit that the host deployed. `packages/sdk/src/version.ts` lists the hosts
3. The commit of the git checkout that the app runs from
4. An ID made from the files of the app, such as `build a1b2c3d`, in `packages/sdk/src/code-hash.ts`
5. The version in `package.json`

The third and fourth need a container or `NODE_ENV=production`, or every change on a developer's machine would look like a deploy.

The other languages follow the same order.

| | The commit is also in | The ID is made from | The last one is | In place of `NODE_ENV` |
| --- | --- | --- | --- | --- |
| Go | The executable, where `go build` wrote it | The executable | Nothing | `APP_ENV=production` |
| Python | | The `.py` files and the lockfile | The version in `pyproject.toml` | `APP_ENV=production` |
| Java | `git.properties` | The classes and libraries | `spring.application.version` | The profile `production` |

.NET does too, with the commit that `dotnet build` wrote into the app, then an ID made from the IDs that the compiler gave the app and its libraries, then the version of the project. In place of `NODE_ENV` is `ASPNETCORE_ENVIRONMENT=Production`, which is what counts when nobody sets it.

PHP does too, with the commit that git has checked out or that Deployer wrote into `REVISION`, then an ID made from the app's folders and `composer.lock`. It has nothing in place of `package.json`.

What the ID of a JavaScript app is made from:

- JavaScript, TypeScript, `package.json` and the lockfile of the folder with the closest `package.json`, or of the whole monorepo. Without a `package.json` it is the folder of the file that was started, and an executable made with `bun build --compile` counts as one file
- Not `node_modules`, hidden folders other than `.next` and `.output`, or anything else that an app writes while it runs. A deploy that only changes settings, SQL files or other data is not seen, and neither is code outside that folder, such as `../shared/db.ts` without a workspace
- An app with more than 20,000 files or 100 MB of code next to it gets no ID and falls back to `package.json`, because it would have to wait

Reading happens once at the start and takes about 1 ms for a small app. An app with 1,000 more files of 4 KB started 14 ms later on Bun and 30 ms later on Node.js.

NestJS finds every provider on its own. The other frameworks have no service classes, so users wrap theirs with `traceService(OrderService)`. Background jobs outside NestJS use `traceJob(name, run)`, queues of BullMQ `traceQueue(queue)` and GraphQL `traceGraphQL(schema)`.

## How it works inside

| Part | Job |
| --- | --- |
| `packages/sdk` | Creates steps, watches requests, queries and calls to other services, records errors, reads loggers, measures the process, removes personal data, sends OTLP |
| `packages/sdk-elysia` | Puts the functions that the app gives to Elysia inside ours, so Elysia itself runs unchanged. See [ADR 0023](decisions/0023-wrap-elysia-instead-of-trace.md) |
| `packages/sdk-nestjs` | Wraps what NestJS runs at its central call sites, so it works with both Express and Fastify, and with every kind of handler |
| `packages/sdk-hono` | Asks the app's router and times the functions that it finds. Nothing is added to the app |
| `packages/sdk-express` | Replaces the methods that Express runs its layers with. The functions of the app stay where they are |
| `packages/sdk-koa` | Gives timed functions only to the code that runs them. The app always finds its own functions in its lists and routers |
| `packages/sdk-nextjs` | Listens to the spans that Next.js makes, and to `instrumentation.ts`. See [ADR 0052](decisions/0052-listen-to-next-js.md) |
| `packages/sdk-tanstack-start` | Goes around the server entry of the app and times what Start is about to run, each time before it does |
| `packages/sdk-fastify` | Times the hooks and handlers that the app and its plugins add, and puts four hooks of its own before them |

In Jest the SDK does nothing. Each test file is an app of its own there, but all share one `node:http`, so every file would measure the requests of all files before it.

### Steps

These rules come from [ADR 0051](decisions/0051-never-replace-what-the-app-can-compare.md) and hold for every adapter.

- `wrap-function.ts` puts a function around one of the app. It has the same name, number of parameters, source text and prototype. A function that is already wrapped is never wrapped again
- `promises.ts` knows when the work is over. A `Promise` that an `async` function has just made is the only one that is replaced. Every other one, a query and an `Observable` stay the same object and get a `then` or `subscribe` of their own, which tells when the app uses them
- Work that nobody waits for ends with the step around it, in `unawaited.ts`. A query that is never started takes no time. A step that runs as long as the app remembers the last 1,000 of these calls
- `contexts.ts` keeps which step is running. It calls the function of the app itself, because each more call adds a line to the stack of every error and takes away from how deep an app can go
- The context of a step makes its span only when someone asks for it, because most steps are too short to be sent
- A copy of the SDK as ESM and one as CommonJS can be in the same app. What both have to know is on `globalThis`, under names that start with `vittas.`

### Requests and calls to other services

| What | How it is seen |
| --- | --- |
| A request that comes in, on `node:http` and `node:https` | `emit` of the server is wrapped, in `node-requests.ts`. Whatever the app listens to on the request and the answer runs in the context of the request |
| A WebSocket that someone opens, on `node:http` and `node:https` | The same `emit`, in `node-upgrades.ts`. The first thing that is written to the connection is the answer. Bun puts a `ws` of its own in place of the library, which answers where nobody can see it, so its `completeUpgrade` is wrapped |
| A request that comes in, on Bun with Elysia, Hono and TanStack Start | Their adapters open it, with `request-span.ts` |
| A request to another service with `fetch`, undici or `node:http` | The runtime announces it on a `diagnostics_channel`, in `outgoing-requests.ts`. Nothing is wrapped, so it does not matter which library loads first |

- The other service continues the trace. When the app sends a `traceparent` itself, that one stays, unless it is the one that came with the request, or one that we just gave to the app. The OpenTelemetry of the app can be in the same trace as we are, so the ID of the trace doesn't tell
- The other service hears what the app's own OpenTelemetry decided about keeping the trace, or else what our caller said, and `01` when there is neither. Every request is recorded either way. See [ADR 0056](decisions/0056-pass-on-what-the-caller-said-about-sampling.md)
- A request that the app gives up with an `AbortSignal` did not fail, unless it took too long
- An answer that the app does not read is over when it came, because its connection can stay open for much longer. On Bun, a long one that `fetch` got and nobody reads has no step at all
- HTTP/2 servers have no request

### Apps with their own OpenTelemetry

An app can have set up OpenTelemetry for itself, and Sentry does so too. The SDK leaves it alone and works beside it, with a tracer, a context and an exporter of its own. The reasons are in [ADR 0050](decisions/0050-run-beside-the-opentelemetry-of-the-app.md).

- Where the app has nothing, `offer.ts` puts the SDK there, so spans, logs and metrics of its libraries go to Vittas. NestJS does this right before it creates the first provider, and Elysia when it compiles the app, so an app that sets itself up before then comes first. Express has no such moment, so there it waits for the first request
- An OpenTelemetry that starts after `offer` finds the place taken and gets nothing, because its API refuses a second one. In Next.js it has to start inside the `register` that `vittas()` gets, which the README says
- `@vercel/otel` and the Node.js SDK of OpenTelemetry read the same `OTEL_EXPORTER_OTLP_*` variables. With the values of the Connect page both send to Vittas, and a request counts twice, so such an app gives Vittas its address in code
- What Sentry sends about the app is left out by its address, because Sentry 11 no longer tells OpenTelemetry about it
- Spans of other libraries pass `processor.ts`, which only lets the attributes on its list through
- What the app sends has to be the same with and without the SDK, span by span. Four things broke that:
  - The instrumentations for `pg` and `ioredis` only see a module that loads after them. The SDK loads both so that it finds them, and does that in `offer`, when the app has set itself up. In Next.js the SDK starts first, and the app had lost every query
  - Instrumentations take their wrapper off and put on another one when they see a library again. Under a wrapper of ours they could not find it, so every query would be two spans. `wrapMethod` lets them
  - With `fetch`, the last one to hear about a request sees the headers of all others, so `offer` also puts the SDK last. Otherwise a request goes out with two `traceparent` headers, and neither counts
  - `@fastify/otel` makes a span for every hook that `addHook` gets, so the hooks of the SDK go where Fastify keeps them. Sentry reads the names of the functions of Hono, so what stands in for one has its name

### Sending

`batches.ts` collects steps and log lines, and `outbox.ts` sends them. Metrics go straight to an outbox. Each kind of data has its own.

- A batch closes after a second, at 2,048 items, or at 2 MB of text. Vittas takes at most 16 MB at a time, and turning 2,048 steps into JSON already keeps the app busy for some milliseconds
- One batch is on its way at a time. It stays until Vittas has taken it, so a restart of Vittas loses nothing. It is sent again after 1, 2 and 4 seconds, then every 5, or later when `Retry-After` asks for it, up to a minute. Meanwhile only one kind of data asks whether Vittas is back, and the others wait for it. The log of the app hears about it at the third failure, because a short restart is nothing to act on. Vittas recognizes bytes that it already has, so sending them twice counts them once
- Up to 16 MB wait, compressed, which is about 200,000 steps. After that new data is dropped. The log of the app says so once, and how much was lost when Vittas is back
- An answer such as 400 or 500 means that Vittas will never take the batch, so it is dropped. The next batch can be fine, so the log of the app says each such status once and never that sending works again after it, and an app that ends still waits for its last data. A 404, a 429 and everything above 500 is tried again, because proxies answer that while the service behind them restarts, such as Traefik with 404 and Cloudflare with 521
- An app that ends waits once, up to 2 seconds, for its last data, and not at all when Vittas was not answering anyway. Apart from that, sending does not keep a process alive. Only opening a connection does, because neither runtime can let go of that. So the SDK gives up on one after 2 seconds, as when a firewall drops it, and tries again later
- An app that is stuck in an endless loop does not stop on Ctrl-C or SIGTERM, only on SIGKILL, because the handler of a signal has to wait for the app. Every app with a handler of its own has this too. Without ours, each restart would lose the last second of data
- Many servers call `process.exit(0)` as soon as they are closed. After SIGTERM or SIGINT, `send-now.ts` then sends what Vittas has not confirmed yet, as after a [crash](#errors-that-end-the-app). Reading the metrics takes a moment that such an app may not give, so the last 30 seconds of a counter can be missing
- In every language, one log line has at most 8,192 characters of text, and 16,384 for all values next to it together. Each value counts its name, its text and 8 more. The one that passes the limit is cut, and those after it are left out. What the SDK says about an exception does not count, so it is always there

### Requests without an answer

When the caller leaves before the app has answered, the request has no status and did not fail. `node-requests.ts` leaves it out, because what `node:http` has by then is only what the framework starts with, such as 404 in Koa. The route is still worth having, because it says which endpoint was too slow for its caller, so Hono and Elysia say there which route it has got to. On Bun, Elysia waits for `request.signal` and does the same, because a handler that never answers would not show up otherwise. Hono on Bun finishes its work anyway, so such a request has the status that the app gave it. Only when it answers because of the error that says that the caller left, such as from `c.req.json()`, nobody gets that answer, and the request has no status either.

Two cases on `node:http` need the error as well. A library such as `express.json()`, multer or `response.download()` says with an error that the caller left, and an app then answers with 500 to nobody. `caller-left.ts` knows such an error, so neither it, the answer nor a step that failed with it is a failure. A database or another service that is lost has the same codes, so an error with a cause only counts as this when the cause is the very error of the connection to the caller. A step often hears of it when the request is over already, so the request keeps the errors of its connection. And when an error comes after the answer has begun, the caller gets a part of it. That request failed, and keeps the status that was sent, such as 200.

WSGI has no word for a caller who left, so Flask and Django only hear of it when they can't read the rest of the body. `caller_left.py` of the Python SDK knows `UnreadablePostError` of Django, `ClientDisconnected` of Werkzeug, and the error of the connection when Gunicorn was reading from it. The same error from a database or another service is a failure.

### How big requests and answers are

The request span has `http.request.body.size` and `http.response.body.size`, the names of OpenTelemetry, for the data transfer on the Requests page. Only bodies count, not headers. A size that is not certain is left out, and the page then says for how many requests it is known.

| Where the app runs | How the size of the answer is found |
| --- | --- |
| `node:http`, which is NestJS, Express, Koa and Fastify everywhere, and Elysia and Hono on Node.js | From the length that `node:http` works out when it sends the answer |
| Elysia and Hono on Bun | From `content-length`, or by asking a copy of the answer. The copy shares the body, which takes under 1 µs for a small one and 0.5 ms for 1 MB |

- The copy is only made when the whole body is certainly in memory: when the functions of an Elysia app returned plain values, and for `c.json()`, `c.text()` and `c.html()` of Hono. Copying a stream would change how the app sends it
- So a stream, an answer that `compress()` made, a file and a `Response` that the app made itself have no size on Bun, unless the app says it in `content-length`
- Other apps that use OpenTelemetry count when their instrumentation sends these attributes, or the older `http.response_content_length`

### Answers that stay open

Some answers end when someone closes them, and not when the app is done: a WebSocket, server-sent events, or the words of an AI as it writes them. The span of such a request has `fw.answered_ms`, the milliseconds from its start until the answer began. Everything about speed takes that as the duration of the request, and the pages show apart from it how long the answer stayed open. [ADR 0060](decisions/0060-a-stream-takes-until-its-answer-began.md) says why.

`answeredMsOf` in `packages/semantics/src/open-ended.ts` is the rule in code. The SDK of every language has a test that goes through the examples in `sdks/open-ended.json`.

**Which requests have it.** Only those with an open-ended answer, and no others. An answer is open-ended when its status is 101, or when its `content-type` is one of these, in any case and whatever follows a `;`:

- `text/event-stream`
- `application/x-ndjson`, `application/ndjson`, `application/jsonl`, `application/jsonlines`, `application/x-jsonlines`, `application/stream+json` and `application/json-seq`, which are names for JSON that is sent line by line
- `multipart/x-mixed-replace`

**When the answer began.** The first row that fits counts:

| Request | The answer began |
| --- | --- |
| Status 101 | When the connection was accepted, which is when its headers went out |
| `GET` and `HEAD` | When the headers went out. It is a subscription, and its first event may come hours later because nothing happened |
| Any other method | When the first part of the body went out, or at the end of the request when none did. Somebody asked for something, and that is the answer. Some apps send the headers before they start to work on it |

- Headers go out when they leave the app, and not when the app sets them. Many servers hold them back until the first part of the body, or until someone flushes them
- An empty part is no part
- When the headers never went out because the caller left, the value is the duration of the request
- The value is a number with decimals, by the same clock as the duration of the span, and between 0 and that duration
- The span still ends when the answer ends. Ended earlier, a stream that breaks halfway would not fail, and its steps would have no request

Each SDK sees it in one of these places. `testOpenAnswers` in `packages/testing` is one table of cases that every adapter for JavaScript goes through on Node.js and Bun, and `CheckOpenAnswers` in `sdks/go/internal/testkit` is the one for Go. Both compare the span with what the caller saw, as `OpenAnswersTest` does for Java and `OpenAnswerTests` for .NET.

| | Headers and first part | End |
| --- | --- | --- |
| `node:http`, on Node.js and Bun | `flushHeaders`, `write` and `end` of `ServerResponse`, in `node-answers.ts`. Every way to answer ends up in one of them | The connection closes |
| `Bun.serve()`, with Hono, Elysia and TanStack Start | Bun sends the headers as soon as it has the answer. The parts are seen in `watched-body.ts`, which puts the body inside another stream, only for an answer that the app goes on to make | The stream ends, breaks or is cancelled |
| A WebSocket on `Bun.serve()` | `server.upgrade()` worked | Bun aborts the `signal` of its request |
| Go, on `net/http` | `Flush`, or more written than the 4 KB that the server holds back, in `internal/core/open_ended.go` | The handler returns. After `Hijack`, when the connection is closed, which `connections.go` looks at every second |
| Fiber | The parts that the server reads from the body, in `stream.go`. It holds the headers back until the first part | The server closes the body, or the connection after an upgrade |
| Spring Boot | A flush, or more written than the buffer of the response holds, in `Exchange` | The request with its async part ends. Spring says when a WebSocket is closed |
| ASP.NET Core | A flush or a write to the body, in `CountedBody`. `StartAsync` alone sends nothing | The server is done with the request, also for a WebSocket |

- When the app has accepted a connection, what failed until then is decided, and whatever fails later is decided at once. Otherwise an error would only show when the connection is closed, hours later
- The work of a WebSocket handler that belongs to no message, such as a timer that it starts, is a part of the request for as long as the connection is open
- Every other stream ends its request with its last part too, without `fw.answered_ms`. One that breaks halfway fails its request with the error, on both runtimes, although its status was 200
- `Bun.serve()` tells nobody whether a body is a stream, and asking an answer for its `body` can change what Bun sends. So `bun-answers.ts` notes it when an answer is made, see [ADR 0070](decisions/0070-note-on-bun-how-an-answer-is-made.md): `Response`, `ReadableStream` and `TransformStream` become a `Proxy` that an app can't tell from the class before. Only what the app makes itself counts: a stream, a generator, or what `fetch` got and the app passes on. A text, a file and a compressed answer of `fetch` go to Bun as they are, or they would lose their length, type or range
- `@elysiajs/node` holds the headers back until the first part, so there a subscription begins with its first event

Plain OpenTelemetry has no such attribute. A request from it counts as answered at once when its status is 101, or when its instrumentation records the `content-type` of answers, as `headersToSpanAttributes` does on Node.js. Otherwise nothing tells a stream from a slow answer.

### Errors of a built app

A bundler puts many files into one and gives functions new names, so without more every deploy would make a new issue of the same error, and a library in the bundle would look like code of the app. `original-frames.ts` puts the file, line and function of the source into a stack right before its batch is sent.

| Build | Without the SDK reading maps | With a `.map` file next to the built one |
| --- | --- | --- |
| `tsc`, `nest build` | The right file and function, and the line of the built file | The right line too. The issue stays the same |
| esbuild, tsup, webpack | The built file with the right function | All right |
| The same, minified | The built file with a name such as `n.pay` or `o` | All right |
| The same, with `node --enable-source-maps` | The right file. Names of minified classes stay as they are | No change, because Node.js has already translated the stack |
| `bun build`, also with `--compile` | Bun reads its own maps. Names of minified functions stay, unless the build has `--keep-names` | No change |

- `source-map.ts` finds the few places in the file itself and never makes an object of it. `SourceMap` of Node.js takes ten times the memory of the file, which ended an app with a small heap
- It works in slices of 3 ms between which the app answers requests. A map of 18 MB takes 0.1 seconds, and no request waits more than 10 ms for it. Only when the process ends, it is read at once
- One map is in memory at a time, and one above 32 MB is not read. Of each file, only the places that were asked for are kept, at most 1,000
- A name stays as the runtime says it, unless the build made it up: it has up to three letters and the source declares no such function, or the source doesn't have it at all. `function-around.ts` then finds the function in the source, because a map only has names of variables. So an error has the same place with and without a build, minified or not
- A frame far to the right in a file without a map, or in a program of `bun build --compile`, makes one line in the log that says what to do
- Maps inside the built file are not read

### Errors that end the app

An error that no code catches ends the process, and what was waiting to be sent would go with it. `uncaught.ts` only looks at such an error. The app still ends, prints and handles it the way it does without the SDK.

- The error gets a span of its own with `fw.uncaught`, under the step that threw it or the request that started the work. The receiver counts it once, and never as a request or job
- While the process exits with a code other than 0, `send-now.ts` sends every batch that Vittas has not confirmed yet, and the last 512 spans and 512 logs that are in none. That also covers an app that gives up with `process.exit(1)`. It takes about 70 ms on Node.js and 15 ms on Bun, and never more than the 2 seconds of a normal exit. The reasons are in [ADR 0047](decisions/0047-send-what-is-not-confirmed-at-the-end.md)
- `send-now.ts` starts its thread without the variables, flags and preloads of the app, or the thread would run the app's own setup again. It gets the headers, certificates and proxy from the first thread
- NestJS catches what goes wrong while the app starts and ends the process itself, so `startup.ts` in `packages/sdk-nestjs` listens there. A module that fails while it is loaded is only seen when `VittasModule.forRoot()` comes before it in `imports`
- A request that was still running is not sent, because it never ended. Its error shows as outside a request
- Nothing is sent when the process is killed, such as by the system when memory runs out

Every batch also names the machine (`host.name`), the runtime with its version, and when the process started. The page of an error shows them for the latest one.

### Elysia

| What | How it is seen |
| --- | --- |
| Hooks, `derive`, `resolve`, macros, parsers and handlers | Wrapped when the app adds a route, in `app.ts` and `hooks.ts`. One without a name of its own is called after its macro, what it adds, or its plugin, in `hook-names.ts` |
| Schemas, reading the body, cookies and turning the result into an answer | Elysia does these itself, so their time is what lies between two functions of the app, in `request.ts` |
| Streams | A step next to the handler from the first part to the last, in `stream.ts`, and the request ends with it. Elysia only warns in the log about one that breaks, so `stream.ts` listens where Elysia reads it |
| WebSocket messages and jobs of `@elysiajs/cron` | A trace of their own, in `background.ts`, because a connection can stay open for hours. The request that opened it lasts as long as the connection |

An answer that breaks its own response schema counts as an error of the app, although Elysia answers 422 as if the caller made it. So does a stream that breaks halfway, although its status was 200. A message or an answer of a WebSocket that breaks its schema never reaches a function of the app, so it has no trace.

When no function of the app could tell the route, `routes.ts` asks the router of Elysia, and then puts the parameters that it found back into each pattern to see which one gives the path.

What Elysia makes of an error can quote what the caller sent. `errors.ts` replaces the message of a body that could not be read and of a value that does not match its schema, whatever status the app answers with. It names the field of the schema and the rule.

Bun can answer constant routes by itself, and then nothing could count the request. So `constant-answers.ts` gives Bun a function for each of them, which sends the same answer. They lose the `ETag` header that Bun adds, and `304` with it. A page that Bun bundles is left to Bun and has no trace.

Our hooks go into a copy of the options of a route, because an app can use the same object for several routes. `edge-cases.test.ts` runs one app with and without the SDK and compares every answer. A case that was wrong once belongs in there.

### NestJS

| What | Where it is wrapped |
| --- | --- |
| Controllers, providers and jobs from decorators | On their class, in `classes.ts`, right before NestJS creates anything |
| `useFactory`, `useValue` and `send = async () => {}` in a class | On the instance, in `instances.ts` and `values.ts`, because there is no class to wrap |
| Guards, interceptors, pipes, filters and param decorators | Where NestJS calls them, in `enhancers.ts` and `middleware.ts` |
| Microservices, WebSocket gateways and GraphQL | The function NestJS builds for each handler, in `messages.ts` and `graphql.ts`, so the step or trace starts before the guards |
| Streams of gRPC | In `grpc.ts`. The messages of the caller arrive in the context of the connection, so what the handler does with them is put back into the trace of the call |
| `@Cron`, `@OnEvent`, CQRS, `@Processor` and `@Process` | On their class, in `background.ts`. A processor of Bull that takes a `done` callback ends when it calls it |
| `ClientProxy`, `ClientGrpc` and BullMQ queues | Where they send, in `clients.ts` and `queues.ts`. They pass the trace on, see [ADR 0022](decisions/0022-link-queued-work-but-measure-it-apart.md) |

`@nestjs/microservices`, `websockets` and `graphql` are not in every app, so `optional.ts` looks them up from where `@nestjs/core` is. Every GraphQL request has the same URL, so its operation is the route. An operation that comes over a WebSocket has no request, so it gets a trace of its own with every resolver in it.

A provider can be a class or an object of any library, and others may already have its functions. So a function is only replaced where nobody can notice. These are left alone:

- Classes of Node.js, NestJS and RxJS, and what a class of the app inherits from them. `built-in.ts` knows them. The whole process uses them, and the SDK as well, which would call itself without an end
- The functions of a plain object, as in `useValue: { send: async () => {} }`. They work without the object, so the app may have given them to others. `traceService` is for those
- What the code of a class or a factory uses as a value, as in `emitter.on('paid', this.send)`, and every arrow function of a class that gives itself to others, as in `bus.register(this)`, or that reads its functions by names from elsewhere, as in `this[name]`. `source.ts` reads the source for this
- An inherited method with a name that starts with `_`, which is a part of a library, or with a decorator that the SDK does not know, because the app may look for it only on the class that has it. The same goes for a parent that asks what its child has written itself, as in `if (this.beforeSave !== Crud.prototype.beforeSave)`
- A method that `for...in` finds, as in classes in the old style, when the object came from a factory. `EventEmitter2` is one
- A `Proxy`
- A logger, which is anything with `error`, `warn` and `log` or `info`, because a line belongs to the step that logs and not to the logger
- A connection to a database, a queue or a broker, and what a class of the app inherits from one, because the driver is timed anyway. Most are an `EventEmitter`

Their work counts in the step that called them.

An inherited method that is timed becomes a method of the child, with the name of the child in its steps. It looks up the one of the parent at every call, because the app can replace that later, as plugins of an ORM and `jest.spyOn(Parent.prototype, 'find')` do.

NestJS hands the handler of a route to guards and interceptors, which may look up what a decorator saved for that function. So the class keeps the method that the app wrote, and only the call is replaced, in `handlers.ts`.

A guard that is a plain object is only a step when it takes long, and such an interceptor never is. nestjs-cls adds one of each to every request.

NestJS and Fastify end the answer when a `StreamableFile` or a stream breaks in the middle, and tell nobody. So their adapters listen to what is given to `reply` and `send`, with `watchStream` of the SDK.

NestJS creates providers in an order that depends on how often each of them waits. The SDK listens to the `Promise` of `instantiateClass` and does not wait for it, or the order would change.

An app can have a second copy of `@nestjs/core`, such as in a monorepo with two versions. The steps of that app can't be seen. Its requests and queries are, and its log says why.

The repo tests NestJS 12. What NestJS 11 does in another way: messages carry no trace, gateways and gRPC have other private parts, and `ClientProxy` has other methods. Try a change to `messages.ts`, `clients.ts`, `grpc.ts` or `observable.ts` with an app on 11.0.0 as well.

### Hono

Hono has one kind of function for everything, and its middleware calls the next function itself. That decides most of the adapter.

- Middleware is two steps, before `next()` and after it, so no step counts the time of the functions behind it. The second one is only sent when it took time, failed or called something
- Hono sees a function with fewer than two parameters as a handler, and so do we. The name of a middleware says if it is a guard, as in Express
- What an error means is known once `onError` has answered, so a step that failed waits for the status of the answer. An error that becomes a 404 is not a failure
- An app inside another with its own `onError` answers its errors itself, and nothing outside it sees them. They are read from the context
- A validator has no name and only tells what it checks when that is right. It is called `validator` until the first request that passes it, then `validate json` or another part
- When `onError` fails too, the server answers with 500, so the request failed with that status. Without a status it would look as if the caller had left
- The route of a request is the one of the function that answered, or of the handler behind it when that was middleware. A guard or `cache()` on `/orders/*` that answers `/orders/7` counts for `/orders/:id`. Only when there is no such handler, the path of the middleware is the route
- The router stays the object that the app made. Routers put a faster `match` in place of their own after the first request, so the adapter keeps a property there that takes the new one and stays in front of it
- The Promise of an `async` handler and the one of `next()` are new at every call, so they are replaced and nothing has to be put on them. Any other Promise follows the rules under [Steps](#steps)
- What a request leaves behind, such as a timer, keeps the `RequestTrace` in memory. So that one lets go of the context and the answer when the request ends
- The SDK offers itself to libraries at the end of the turn in which the app is made, because `app.use(sentry(app))` sets up its own OpenTelemetry after `vittas()`. One that is set up after an `await` still comes too late
- What a stream does while it is sent shows under the handler that started it. The stream has no step of its own, because the app can make one in any way, and timing it would mean putting it inside another
- On Bun, a file ends its request when the handler returns. Bun does not say when it has sent an answer, and a file that is put inside another stream loses its `content-disposition`. On Node.js the whole answer counts
- A WebSocket on Bun is known from `upgrade()` of the server, in `upgrades.ts`. What the handler answers after that is empty, and nobody gets it

### Express

A router of Express is a list of layers, and each layer has one function of the app. Express runs every layer through a few methods that all layers share. The adapter replaces those methods, and never a function of the app, so `layer.handle` stays what the app gave.

- Middleware is over when it calls `next()`, because it does not get control back. So it is one step, unlike in Hono and Koa
- A router is looked at when a request enters it, because it can be added to at any time and made inside a handler
- The pattern of a route is put together from the routers on the way to it. `router` 2.3 keeps the path of each layer, and Express 4 keeps a `RegExp` that says where each parameter was. Between them there is only a function that matches, so `paths.ts` asks it about a made up address and sees what comes back
- A guard that rejects a request runs before its route. The adapter then looks for the route that it would have been, or every rejected request would be without one. Something that answers on a path of its own, such as `app.use('/graphql', …)`, does not get the name of a catch-all route behind it
- A browser asks with `OPTIONS` before it uses a route of another site, and `cors()` answers that in front of all routes. It counts for the route that has the path, whatever its method
- Express 4 does not wait for a `Promise`. The failure of an `async` handler is recorded, and Node.js or Bun still treats it as they do without the SDK. A function that is not `async` and returns a `Promise` that fails is not marked as failed
- An app from another copy of Express that is mounted inside has no steps of its own, because its layers have other methods

`tests/same.test.ts` runs one app with and without the adapter and compares the answers.

### Koa

- Middleware is two steps, before and after `next()`, as in Hono
- Koa makes the answer from `ctx.body` after all functions are done. For a large object this blocks the process, so it has a step of its own when it takes long
- `app.middleware` is a view of the list of the app. Reading by position gives a timed function, because that is how Koa and `koa-mount` run them. Everything else, such as `includes`, `filter` and a loop, works on the functions of the app
- Every router puts itself on `ctx.router` right before it joins the functions that match, and calls the first of them in the same turn. For just that long, `timeRouter` puts timed functions into the matched entries. So routers are seen wherever the app has them, also inside `koa-mount` and `koa-compose`
- `ctx.mountPath` and `ctx.onerror` are watched in the same way, in `watch-contexts.ts`. What is put on a context becomes a field of it as before, and a getter of the app is left alone
- The route is the last one that a request got to, unless there was an answer already when the handler called `next()`. The path that `koa-mount` takes off counts for it. What the app takes off by itself, such as `/en`, does not
- A guard that rejects a request runs before its route, which is then looked up. Which routers are inside `koa-mount` or `koa-compose` is only known after a first request got to them, and until then a guard in front of them leaves the request without a route
- The last function of an app without a router is its handler. When a router turns out to be inside, it becomes middleware
- An error of a function belongs to its step. The request itself has one that no step knows, such as `next()` called twice
- Work that stops because the caller left is not a failure. Any other error is one, also when nobody waits for the answer anymore
- Koa listens to the work of all functions, and nobody else may. When its own error handler fails, that has to end the process as it does without the SDK
- Functions that `koa-compose` joined are one step, because it does not say which ones they are. The middleware of an app that `koa-mount` adds needs its own `vittas()`
- An app can give itself another list with `app.middleware = ...`, and that one is timed too
- OpenTelemetry and Sentry put functions without a name in place of those that the app adds, inside `app.use()`. `given.ts` compares what goes in with what is there afterwards, so steps keep their names
- A `next()` that Koa refuses, because it was called before, belongs to the function that called it. No function behind that one has failed with this error, which is how `SurroundingStep` knows
- `routing-controllers` answers errors by itself, so a failed request has no error, unless `defaultErrorHandler` is `false`

These differences are left:

- `app.middleware[0] === fn` is false, unlike `app.middleware.includes(fn)`
- `'router' in ctx` and `'mountPath' in ctx` are always true
- `ctx.render` is another function than `app.context.render`
- `next()` settles a few turns later, so `Promise.race([next(), somethingDone])` can have another winner

`tests/same.test.ts` runs many small apps with and without the adapter and compares the answers.

### Fastify

- Fastify does not show which hooks and routes were added before, so `vittas()` comes right after `fastify()`. Plugins inherit the methods that the adapter replaced, whatever their encapsulation
- Reading the body, checking schemas and making the answer are done by Fastify itself, so their time is what lies between two functions of the app, as in Elysia
- A rejected request says which part was wrong, because Fastify leaves it on the error. `rejection.ts` replaces the message where it quotes what the caller sent, also when the app answers with a 5xx or puts the error in the `cause` of its own
- What `addHook` gets is replaced right there. The hooks, handler and error handler in the options of a route are not, because plugins read those options and an app can change them until it starts. `routes.ts` replaces them right before the first request of each route, in the object that Fastify itself runs them from. That object is internal. A version of Fastify that keeps it elsewhere loses these steps and nothing else
- Each reply has its own `send`, which tells when the app answers. A hook of ours for that would change what `reply.send()` throws into the app, see [Fastify in the stack notes](stack-notes.md#express-koa-and-fastify-adapters-only)
- A step ends when the caller leaves, so a handler that hangs is still seen. When its function fails with an error of the app after that, `failLate` adds a step with the name of the first and "after the caller left", because a span that was sent can't take an error anymore
- The SDK offers itself as the OpenTelemetry of the process in `onReady`, so an app that sets up its own after `vittas()` comes first

`same-app.ts` is one app that runs with and without the SDK, and a test compares every answer on Bun and Node.js. A case that was wrong once belongs in there.

`app.inject()` inside a request is a part of that request, and HTTP/2 has no requests, only steps.

### Next.js

- Next.js has no place where an app is made, so nothing can be wrapped. It makes spans of its own through the global OpenTelemetry, and `spans.ts` turns those that run code of the app into steps. `describe.ts` has the list. The spans are documented, and `next.ts` has everything else that we read from it
- When the app has its own OpenTelemetry, that one gets the spans as before, and each one that matters gets a step beside it
- Next.js asks to make a page in advance and gives up when something in it reads the clock or makes an ID, with `cacheComponents`. Whatever the SDK does there goes through `aside()` in `runtime.ts`, or a page that works answers 500 only because it is measured. `cached-pages.test.ts` proves this, on a server that runs, because `next build` does not start the SDK
- Errors come from `onRequestError`, with the headers of their request as the only thing that says where they belong. React may go on with a page from the work of another request, so the running step says less
- React makes a copy of an error in a server component, without its message. `failure.ts` knows it by its digest
- Next.js refuses a body for an API route with an error that it also gives to `onRequestError`. It answers 400 or 413, so that is no failure. An error of the app with a status is answered with 500, so only the messages of Next.js tell them apart
- Work in `after()` has no span, and an error there does not reach `onRequestError`. `after.ts` sees both in the storage that Next.js runs it in, and gives it a step. An error of a `Promise` that nobody waits for is only in the log, where it belongs to its request
- A build takes away the names of classes, so `traceService` needs one for them
- A page that is made again after its caller got an older one is a job when it fails, under that request
- Server actions have no span. `actions.ts` sees them in the storage that Next.js runs them in
- Its built files get their names from the source in any case, because Next.js names functions after where they are in its own code. See [errors of a built app](#errors-of-a-built-app)
- The package has a second entry for the Edge runtime and the browser, `unmeasured.ts`, where every function does nothing. Next.js builds `instrumentation.ts` and shared files for them as well

### TanStack Start

The build of Start turns the app into one server and bundles this package with it, because it names `@tanstack/react-start` as a peer. What the adapter needs has no public hook, so `start.ts` in `packages/sdk-tanstack-start` has the shape of everything it uses.

| What | How it is seen |
| --- | --- |
| Middleware of every request | `#tanstack-start-entry` is the `src/start.ts` of the app after the build. The adapter loads it with the first request, as Start does, and replaces the functions in the options of the middleware |
| Routes with their loaders, `beforeLoad` and server routes | Start enters its context right before it looks at the route. The adapter goes around that, gets the router of the request and times what is in its routes, once for all requests |
| Server functions with their middleware and validators | Start adds the list of a function to the list of the app when it calls it. The adapter gives it a list of its own, whose `concat` sees both |
| Drawing a page | The functions of `react-dom/server`, which Start calls on the module each time |

- Start knows middleware by its object and runs it once for each request, so the objects stay and only the function in their options is another one
- A server function is the handler when the caller asked for it, and a provider when a loader or another function calls it
- The route of a server function has its file and name in place of the hash in its address. They are known after its first call, so before that a call which a middleware for every request rejects has no route
- A failed step waits for the status of the answer, as in Hono. Start answers with 200 when a server function fails or a part of a page can't be drawn, so then the error fails the request without the status. How the outermost function around a server function ended is what its caller got
- A page is over when Start has sent its last part or the caller has left, also on Bun
- A validator with a Standard Schema makes Start throw all its problems as JSON. Another error takes its place, with the fields and rules
- Start answers with 200 when a validator refuses the input too, where other frameworks say 400. So the adapter takes it for a 400, but only for the function that the caller asked for, and only when the error lists the fields. Any other error of a validator can be one of the app, such as a list of countries that did not load, and input that the app made itself is its own mistake
- Vite and Nitro answer files on the same server. `isShared` in the rules of the framework leaves out every request on `node:http` that never reached the adapter and has no step
- With source maps for the server, `rules.ts` turns the lines of an error back into those of the source, also when Nitro has built the output of Vite once more
- A file with a server function goes to the browser too, with everything around the function. The `browser` condition of the package gives it `unmeasured.ts`, which does nothing. Bundlers for Cloudflare Workers take that one as well
- Nitro bundles `pg`, and then nothing can be put around it. `traceDeps: ['pg']` keeps it a package of its own. Libraries that publish through `diagnostics_channel` are seen either way
- Nitro puts libraries into files in `_libs`, with source maps that are empty. `rules.ts` gives them a path in `node_modules`, so they never look like code of the app
- While Start writes pages to files during a build, nothing is measured
- The tests build a real app. `same-answers.test.ts` compares it with and without the SDK

### Databases

These databases show up without any setup, and so do ORMs built on them, such as Drizzle and TypeORM. [Go](sdk-go.md#databases), [Python](sdk-python.md#databases) and [Java](sdk-java.md#databases) have their own, PHP has [everything that goes through Laravel](../../sdks/php/README.md#databases-it-sees-by-itself), and [.NET](../../sdks/dotnet/README.md#databases-it-sees-by-itself) has every driver that tells about itself.

| How | Library and lowest version |
| --- | --- |
| The library publishes through `diagnostics_channel` | `postgres` 4.0, `mysql2` 3.20, `ioredis` 5.11, `redis` 5.12 |
| Wrapping `query` of the client and `connect` of the pool, in `pg.ts` | `pg` 8.0.3 |
| Wrapping Bun's client | `Bun.sql`, `Bun.redis` |

`ioredis` announces a command when it writes it, which can be long after the app asked for it: with `lazyConnect`, automatic pipelining or while it connects again. So `ioredis.ts` also makes it write each command inside the work that made it. `libraries.ts` finds both packages, also when the app loads them after the SDK, and when only another package depends on them, as an ORM or BullMQ does with pnpm. For that it looks at the files that make their classes and not at the package. In an app that is bundled together with its packages nothing can be found, and then `pg` is missing and such commands can land in another request.

An error of Prisma counts beside the one of the database behind it, such as `P2002` and `23505`, because Prisma does not say that one caused the other.

Every query of `pg` first asks a pool for a connection, so that is a step only when it took 1 ms or longer. A query that waited in the queue of the pool belongs to who asked for it, not to who gave the connection back. The shape of a statement is worked out once and kept for the next time, up to 500 statements for each kind of database.

`bun:sqlite` and MongoDB don't show up yet. Their time counts in the layer that calls them. Outside NestJS, a service can be wrapped with `traceService()`.

Rules that are on purpose and not obvious from the code:

- Small steps that end within 1 ms, don't fail and call nothing else are not sent. This only covers providers, fields of GraphQL, param decorators, body parsing, what Elysia does itself after the handler, opening and closing a WebSocket, and middleware without a name in NestJS. Their span is only made when something needs it, because an app has far more of these than of all other steps
- Steps go at most 100 deep. A loop that calls itself, such as polling with `setTimeout`, puts every round inside the one before it, and would fill the memory
- What a request or job leaves behind belongs to it when it starts within 5 seconds of its end, such as an email. Without a limit, a timer that the first request started would fail in the name of that request for as long as the app runs. A step that is still going on can take longer, such as a report, and what it calls is kept for 10 minutes. Later work is outside of any request, as at the start of the app: calls get no step, and lines in the log, exemplars, jobs for a queue and spans of the app get no trace from it. `contexts.ts` decides this in `active()`, the one place where everything asks where it belongs, by the rule in `entry.ts`
- The stack of an error is read when its request is over, or a second after the step failed. Until then `processor.ts` holds the step back, because the text of a stack is made when someone first reads it, and what an app adds to the message after that would be missing in its own log. What ends after it in the same trace waits too, so a job never arrives without the step that made it fail. At 1,000 waiting steps all of them go, because a loop that fails without a pause keeps every timer from running
- An error records its deepest cause, but the stack is joined up to the app's own code. What the caller got decides whether an error is one of the app: behind a 4xx it is not, even if the error itself says nothing. The adapters hold a failed step back until the answer is known for this, except in two. In NestJS only the request waits, because its exception filters come right after the step. In Next.js nothing waits, because it does not say what a function was called for, so a step that failed shows as failed behind a 4xx too. The receiver [does the same](error-grouping.md) for every framework. `RpcException`, `WsException` and `GraphQLError` are no errors of the app either
- The error of a validator is sent as the fields and the rules they broke, such as `Invalid input at amount: Expected number`, whatever the caller got. Joi, Valibot and Yup write the value into their messages, and Zod the names of undeclared fields. `invalid.ts` knows the libraries
- Outside HTTP there is no status, so a message fails when an error reaches the end and no filter for that kind of error caught it
- Most frameworks don't say which middleware checks permissions, so we go by its name. The `layers` option corrects it

## Requirements

- In JavaScript, Bun comes first, and it must also run on supported Node.js versions (22.15 and later, as OpenTelemetry requires). Parts that use Bun's API have to skip themselves without Bun
- The only dependencies are OpenTelemetry and `packages/semantics`, because it is installed in users' apps. `scripts/pack-sdk/javascript.ts` fails if any other gets in. The SDK for PHP only needs Laravel, and the one for .NET needs nothing. The others only need OpenTelemetry and the framework or driver that the app has anyway, and the one for Python also names `requests`, which OpenTelemetry brings along and it uses itself
- If the SDK fails or the destination doesn't answer, the app must not slow down or break. Code that runs inside the app's calls goes through `safely()` in `packages/sdk`, so a mistake in it costs one measurement and nothing else
- An app answers the same with and without the SDK, byte for byte, and its errors reach it as they were thrown. An error keeps its list of callers, which `chain()` in `packages/sdk` takes care of, because `.then` cuts it on Bun
- Bodies, headers, query strings and values in SQL are never collected. `packages/sdk/src/processor.ts` only sends attributes on its list. Logs are the words of the app itself, so they are sent, without [the secrets in them](logs-and-metrics.md#secrets). Other instrumentation can collect all of these, such as `@elysiajs/opentelemetry`, so the receiver leaves out bodies, cookies and headers with secrets under the names that OpenTelemetry and it use, in `apps/ingest/src/otlp/private.ts`. An attribute that the app named itself is kept
- Texts that anyone can write into, such as a path in a log line, are cleaned in linear time, or one request could stop the app. `cleaning.json` in `sdks` has examples that the SDK of every language cleans the same way
- The message of an error loses its secrets and the values that a database refused, in `error-text.ts`. In a path, ids, keys and email addresses become `:id`, in `path.ts`
- Every trace is sent. The SDK doesn't sample, because the receiver decides. See [ADR 0004](decisions/0004-count-every-request.md)
- Tests with the real frameworks check the layers and order of spans on both Bun and Node.js
- An adapter works with the oldest version that its `peerDependencies` allow. Only import what that version exports, or the app does not start. In Go, `go.mod` has the oldest version, and in Python, Java, PHP and .NET the tests run with the oldest and the newest
- What one SDK can do, the others can too, unless the language or the framework makes it impossible. Then its README says so, and [What each SDK can do](sdk-capabilities.md) has the reason

## Changing the SDK

The SDK has its own version, `SDK_VERSION` in `packages/semantics/src/sdk.ts`, for all adapters and languages together. Go has it in `sdks/go/internal/core/runtime.go` and the `go.mod` files, Python in `pyproject.toml` and `_version.py`, Java in its three `pom.xml`, PHP in `sdks/php/src/Internal/Send/Sdk.php`, and .NET in its `.csproj`. Packing fails when they differ. A published version never changes, because apps lock the file by its checksum.

- The first change after a release raises `SDK_VERSION`. Later changes keep that number until it is published. Forgetting it fails the build of `ingest` with a message that says so. A new version of tsdown or OpenTelemetry counts as a change too, when it ends up in the package
- `bun run sdk:keep` adds the current version to `packages/sdk/published`, right before a release. See [Release a version](development.md#release-a-version)
- Never edit or delete a file in that folder. The release checks it against the previous tag
- The receiver doesn't have to accept what older SDKs send during the [proof of concept](plan.md#stage). When it stops, apps need the new version from the Connect page

The reasons are in [ADR 0020](decisions/0020-keep-every-sdk-file.md).

## Adding an adapter

1. Create `packages/sdk-<framework>` that calls `start()` and creates steps with `startStep()` from `packages/sdk`. In Go it is a module in `sdks/go` that uses `internal/core`, and in Python a folder next to `_core`
2. Write a real app in `tests/app.ts` and compare the `outline` you get from `launchTracedApp()` in `packages/testing`. In Go, `internal/testkit` does the same inside a test, and in Python `tests/collector.py`
3. Compare the answers of that app with and without the SDK, also for errors, streams, `HEAD` and unknown routes
4. When the framework knows something that Node.js can't tell, such as which requests are only files, give `startAlone()` its `FrameworkRules`
5. Add its ID to `NPM_ADAPTERS`, `GO_ADAPTERS` or `PYTHON_ADAPTERS` in `packages/semantics/src/sdk.ts`. TypeScript then points to where the Connect page needs example code, in `apps/web/src/features/connect/guides`

6. Build a backend with the framework outside this repository, the way a team would: several files, a database, login, checking the input, a service that calls another one, a queue. Follow the Connect page to add the SDK, run it on a real server and send it real traffic. Then compare what Vittas shows with what was sent. The project owner [asked for this](../sources/2026-12-29-flask-sdk.md) for every SDK. It finds what tests of one step can't, such as a step that Vittas counted as a request of its own

How the SDK reaches users is in [ADR 0014](decisions/0014-serve-sdk-from-ingest.md) for npm, [ADR 0036](decisions/0036-receiver-is-the-registry-for-go-and-java.md) for Go and Java, which PHP and .NET follow, and [ADR 0042](decisions/0042-python-installs-a-file.md) for Python.

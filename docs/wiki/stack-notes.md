# Stack notes

Behavior that was not what we expected and cost us time. The versions are in `package.json`, and the reasons for pinning them are in [ADR 0009](decisions/0009-pin-release-candidates.md).

## Bun 1.5

- Dependencies are kept apart per package, so a file at the root can't import another package's dependency. That is why scripts live in the `scripts` workspace
- `uncaughtExceptionMonitor` is not told about a rejection that nobody handles, although Bun ends the process because of it. On Node.js it is. Listening to `unhandledRejection` keeps the process alive, so the SDK records the error, stops listening and rejects again
- `beforeExit` comes before `unhandledRejection` when the rejection is the last thing that happens, and the process then ends even if the handler starts a timer. On Node.js `beforeExit` comes last. A test app needs something open, like a real server
- A `Worker` started in an `exit` handler still runs while the main thread waits with `Atomics.wait`, on Bun and Node.js. It is the only way to send something at that point. Give it `execArgv: []` and `env: {}`, or it could run the preloads of the app again
- `bun test --bail` skips `afterAll`, which leaves processes and containers started by tests behind. Don't use it with `tests/e2e`
- Bun reads `experimentalDecorators` from the `tsconfig.json` in the folder it runs in, not the folder of the file. A NestJS app has to be started from its own folder
- Methods of `Bun.RedisClient.prototype` can be replaced, but `configurable` is false. Wrapping them with `Object.defineProperty` has to keep the original attributes
- Errors from `Bun.sql` have no stack, so use the stack of the caller
- Bun takes an unknown `TZ`, such as `Bangkok` or `GMT+7`, for UTC without a word. `readEnv` refuses it
- `Bun.sql` waits forever for an answer on a connection that broke without a word. `connectionTimeout` is only about connecting, and `idleTimeout` leaves a query that waits alone. `close({ timeout: 0 })` is what makes it fail, so `connectPostgres` does that when PostgreSQL is silent
- A query of `Bun.sql` or postgres.js is a `Promise` that starts at the first `.then()`. A part of a larger query must never start, so the SDK may only wait for one together with the app
- On Bun, a `.then`, `.catch` or `.finally` removes every async caller from the error's stack. Awaiting inside an async function keeps them. On Node.js it is the other way round: `.then` keeps them without adding a line of its own. The SDK does one on Bun and the other on Node.js
- `Bun.serve` waits for a `Promise` without calling its `then`, so one with a `then` of its own never hears about it
- A function that ends with `return other()` leaves the stack before `other` runs. So an endless recursion of that kind hangs Bun, where Node.js throws a `RangeError`
- Bun stacks have no class names and leave out functions that end with `return other()`. Messages differ from Node.js too, such as `undefined is not an object (evaluating 'a.b')`
- `toMatchObject` in `bun test` accepts any `Date` for a `Date`, so a wrong time passes. Compare times on their own with `toEqual`
- `ReadableStream.from` works, but the types of the DOM don't have it, so shared code creates a `ReadableStream`
- When a stream fails, whatever it had read ahead is gone. A file that is cut off therefore has to be read in small pieces, or its first entry is lost together with its end
- An `async` function that returns a client of Eden never ends, because the client answers to `.then` like a promise
- `Bun.Glob` doesn't support `/` inside braces
- `fetch` has no option for the DNS lookup. To connect to an address that was checked before, put it in the URL, the name in the `host` header and in `tls.serverName`. The certificate is still checked against the name
- `fetch` and `dns.lookup` look names up on a few threads that the whole process shares. A name whose server is silent keeps one for about 10 seconds, also after the `signal` of the request ended, and everything else that needs a name waits behind it. `dns.Resolver` uses no threads and has `cancel()`
- `dns.Resolver` doesn't read `/etc/hosts`, nor `search` and `ndots` in `/etc/resolv.conf`. With `timeout: 2000, tries: 2` it gives up after 6 seconds, because the second try waits twice as long
- With a proxy in the environment, `fetch` asks it for the host in the URL. An address that was looked up before gets there as an IP address
- `spyOn` on a `node:` module only reaches code that uses its default import, such as `dns.lookup` and not `import { lookup }`. It keeps every argument and result, which looks like a memory leak in a long test
- `bun build` replaces `process.env.NODE_ENV` with `production` while it bundles, whatever it is when the app runs. Read it from a variable that holds `process.env` when the real value matters
- In an executable from `bun build --compile`, `process.argv[1]` is a path such as `/$bunfs/root/server`. Reading that file works and gives the bundled code
- `fetch` cuts a connection that is silent for 5 minutes, even with a longer `signal`. Turn that off with `timeout: false`, which the types don't know
- `Bun.serve` cuts requests that take more than 10 seconds to answer. `web` sets `idleTimeout: 60`, because testing an AI connection takes longer
- A package installed from a URL is locked by its checksum, in npm too. When the file behind the URL changes, a clean install stops with `Integrity check failed`. See [ADR 0020](decisions/0020-keep-every-sdk-file.md)
- `fetch` publishes on the `undici` channels of `diagnostics_channel` only from 1.5.0 on. Before that, Bun also forgets a tracing channel that nobody holds, together with its subscribers, so `packages/sdk/src/channels.ts` holds them
- `availableParallelism()` knows the affinity of the process, and the limit of a container only with the second version of cgroups. Node.js 22 still doesn't see one below a whole processor or one of a group inside another. So `packages/sdk/src/processors.ts` reads the limit itself
- Bun says `beforeExit` again when a `FinalizationRegistry` calls back after the first time, which depends on when memory is cleaned up. `node:diagnostics_channel` has one for every channel that nobody holds
- Before 1.5.0, an answer made with `clone()` can lose its `content-type` for a `HEAD`, or get `application/octet-stream` when it had none. That is what the SDK for Elysia sends for a constant `Response` there
- `Bun.serve` sends the headers as soon as it has the `Response`, also when the first part of a stream comes much later. When the caller leaves, it cancels the stream with an `AbortError`, and for a `HEAD` it cancels it at once
- `Bun.serve` aborts the `signal` of a request that became a WebSocket when that is closed. `upgrade` of the server can be replaced on the server itself
- Reading `body` of a `Response` with a `Blob` in it loses the `content-type` of the `Blob`. Reading `headers` of one with a slice of a `Bun.file` turns the status 206 into 200. Nothing tells a body that is a stream from one that is not, and `body` of `Response.prototype` can't be replaced. `Bun.inspect` tells, but reads the whole body for it
- Bun reads source maps only for what `bun build --target=bun` or `--compile` made. Functions keep their minified names, unless the build has `--keep-names`. For code of other bundlers it has no flag like `--enable-source-maps`
- `Bun.serve` sends the `body` of a text in a new `Response` with its length and type. Once that is inside another stream, both are gone
- An answer of `fetch` keeps `content-encoding: gzip` although its body is decoded. `Bun.serve` leaves the header out when it sends that answer, but not when its body is inside another stream, and then nobody can read it
- Bun puts a `ws` of its own in place of the library, which sends the answer to an upgrade without calling `write` of the socket. `process.getBuiltinModule('ws')` returns it
- `_header` of a `ServerResponse` is a single space on Bun, where Node.js has the text that it sends. `getHeader()` also knows what `writeHead()` got, which it does not on Node.js
- Older versions fail in ways that look like our bugs. On 1.4.5 the NestJS test app stops with `undefined is not an object (evaluating 'descriptor.value')`. Check `bun --version` first

- In a Bun shell template, a line break starts a new command. Pass long commands as an array: `` $`docker ${args}` ``
- A slice of a text keeps the whole text in memory. For a short piece of a long one that stays around, copy it with `Buffer.from(piece).toString()`
- `server.stop()` waits for uploads without a limit, so one that stalled keeps the process from stopping. `server.stop(true)` cuts them off
- An answer that is sent without reading the body reaches the client, and the connection can be used again
- A regular expression with two `.+?` in a row, or one that begins with `.*` without `^`, takes seconds on a long line that doesn't match. Say what a part may not contain, as `packages/core/src/stack` does

## Elysia 2 RC

- Schemas and macros come before the handler: `.get('/path', { query }, handler)`. The version 1 docs have it the other way round
- The body is checked before the `derive` of a macro runs. A write with a wrong body answers 422, even to someone who isn't signed in or isn't allowed to do it. A test of permissions has to send a valid body
- Whatever a function for `parse` throws becomes a 400 for a broken body. To look at the key before reading the body, use `parse: 'none'` and set `context.body` in `transform`, as the receiver does for `/v1/deploys`
- `.onError(Error, ...)` also catches Elysia's own errors. Return `undefined` for `HTTPError` and `ElysiaError`
- A handler that returns `.then(genericFunction)` loses its type in Eden. Use `async` and `await`
- Eden turns text that looks like a date into a `Date`, so we set `parseDate: false`
- A handler that returns `null` sends an empty response. Eden reads it as `''` even though the type says `null`. Return an object, such as `{ saved: null }`
- Wildcard routes are not in the treaty type, so signing in and out uses `fetch` in `lib/api.ts`

## Elysia 1 (adapter only)

- Elysia reads the source of handlers and hooks to decide what code to write for a route, so a function around one of them has to show the same `toString()` and constructor. `.trace()` changes that code, see [ADR 0023](decisions/0023-wrap-elysia-instead-of-trace.md)
- `mapDerive` and `mapResolve` replace the context with a new object
- An error in `onRequest` gets an HTTP 200 response. That is how Elysia itself behaves
- With `aot: false`, Elysia ignores `.wrap()`, and answers 500 to a body that it cannot read
- In an app that signs its cookies, Elysia writes `await` into the code of every route that has a hook. When nothing on the route is async, that code does not compile and Elysia ends the process at the first request, also without the SDK
- `precompile: true` changes more than the time of compiling. Some wrong inputs get a 500 in place of a 422, so the SDK never turns it on or off
- Up to 1.4.20, a constant answer whose route has a parser, a `transform`, a `beforeHandle` and an `afterHandle` skips all of them, and its schemas too
- Older versions export fewer classes, such as no `InvalidFileType` in 1.4.10, and make `fetch` a function that replaces itself in place of a getter
- A hook that a route has as an option is read by its shape. As a bare function, `resolve` adds to the context. As an object without `subType`, what it returns becomes the answer and the handler never runs
- `add` changes the options object that the app passed in. Without the SDK, a frozen one throws, and one that is used again for another route can lose a guard inside a nested list
- Anything in `.wrap()` stops Bun from answering constant routes by itself. The code that Elysia writes instead cannot send a Promise twice, a page that Bun bundles, or a `Response` with `precompile: true`
- `throw undefined` breaks the error handling of Elysia. On Bun the caller gets a 500, and on Node.js the process ends, also without the SDK
- On Node.js, a constant answer that is a Promise has a body only the first time, and a `HEAD` for a stream has a `Content-Length` that is no number, also without the SDK
- The `data` of a WebSocket is a copy of the context, so the two only share what is inside, such as `request`
- With `aot: false`, a body that is no JSON gives the bare `SyntaxError` of `JSON.parse`, which looks like one of the app
- An error of `open` in `.ws()` reaches `onError` while the request that asked for the connection still runs, with the context of that request
- The router leaves `%2F` in a parameter in new versions of Elysia 1.4, and decodes everything else
- `@elysiajs/opentelemetry` reads `OTEL_EXPORTER_OTLP_*` too. It writes the headers, cookies and bodies of every request into its spans, and sends them wherever these point
- `@elysiajs/opentelemetry` makes a context that returns a span for every key that it is asked for
- `request.url` is no address when the caller sends no `Host`, as old load balancers do with HTTP/1.0, or a wrong one. Elysia still answers, so never pass it to `new URL()`

## NestJS (adapter only)

- A class that NestJS injects has to be imported as a value. With `import type` the app still compiles, then fails to start because the type is gone at run time
- Decorators store their data on the function. After wrapping a method, copy its metadata, or its route disappears
- Function middleware is wrapped in a class with a random name. Read the name at `MiddlewareBuilder.apply`
- A middleware class may have no `use` on its prototype, because `use = (req, res, next) => {}` is made with every instance. `ClsMiddleware` of nestjs-cls is one. Ask `isMiddlewareClass` of NestJS whether something is a class, and never call it as a function
- A guard, pipe, interceptor or filter can be any object, even one without a `constructor`
- `mixin()` gives a class a random name on every start, so `AuthGuard('jwt')` never has the same name twice. The source of the class still has the written one
- NestJS leaves filters out for GraphQL fields, unless `fieldResolverEnhancers` has them. An error of a field goes straight into the answer, which has status 200
- NestJS before 12.0.4 cannot carry metadata over TCP, Redis and the like, so the service that answers gets a trace of its own
- A TypeORM repository keeps its entity class in a property, and other clients keep callbacks and listeners. Replacing one of those breaks the library, often in a place far away
- Pass a method on before it is wrapped, as in `emitter.on('paid', this.send)` in a constructor, and `emitter.off` does not find it later. So wrap a class before anything is created from it
- BullMQ asks `opts.telemetry` for a tracer when it adds a job, and saves what `getMetadata` returns with the job. `bullmq-otel` uses the same format
- In NestJS 11, the `Observable` that a streaming gRPC handler gets has a hidden member, and the call hangs when the handler gets another one in its place
- `getError()` of a `KafkaRetriableException` returns the exception itself, so code that looks for the innermost error has to stop somewhere
- The logger calls a message that is a function only in some versions and formats. Calling it a second time to read the line would count twice in an app that counts there
- The exceptions of nestjs-zod only say `Validation failed` or `Internal Server Error`. The error of Zod is behind `getZodError()`, and `cause` is empty
- NestJS takes a provider with a `then` for a `Promise`, and waits for it
- NestJS creates providers in an order that depends on how many microtasks each one takes, so one more `await` around `instantiateClass` changes it. Its `instanceDecorator` is not in 11.0.0 yet
- `AsyncLocalStorage` is a getter of `node:async_hooks` on Node.js, and classes of an app can be providers next to it. Wrapping its methods stops the process, because every step calls them
- BullMQ 6 needs `ioredis` next to it. Without it, the app uses a whole CPU and says nothing

## Hono (adapter only)

- `response.status` of `@hono/node-server` before 1.19 builds the real `Response`, and the answer then has other headers. It is kept with what it was made from under a symbol named `cache`, which `packages/sdk-hono/src/status.ts` reads
- An app with its own `onError` that is added with `app.route()` gets its handlers wrapped in functions without a name. The original is in `__COMPOSED_HANDLER`
- `next()` can be called without waiting for it, twice, or after the answer was sent, as `timeout()` does. The functions behind it then run on after the request has ended
- A second `.then` on the promise of `next()` cuts the list of callers off an error on Bun. Return the promise that was chained
- `SmartRouter` and `RegExpRouter` assign `this.match` during the first request. What wraps `match` has to survive that
- Before version 5, Hono lets what is not an `Error`, such as `throw 'text'`, out of `fetch`. Version 5 makes it an `Error` and calls `onError`
- Hono 4 accepts a route without a function and fails when it is requested. Hono 5 refuses it at the start
- `JSON.parse` puts a piece of the text into its error, on Node.js and Bun, and `c.req.json()` passes it on. `error-text.ts` hides it
- Hono 5 only has ES modules. `app.mount()` became `mount()` in `hono/mount`, and `hono/bun` became the package `@hono/bun`

## TanStack Start (adapter)

- `createServerFn` answers a call with status 200 when the function throws an `Error`, unless it set another one with `setResponseStatus`. Only the body says that it failed
- The browser can only call a server function that a page uses. Any other gets 500 with `Server function info not found`
- An error inside `Suspense` only reaches `onError` of React. The page still has status 200
- The mark on the middleware of `createCsrfMiddleware()` is only there outside production
- `vite dev` on Bun gives code that Vite handles React for Node.js, while packages that Bun loads itself get React for Bun. Those are two modules
- Middleware that `createStart()` makes inside its function is new for every request
- A page is sent with Start's own times in it, such as `u:1798547569468`, so two answers are never the same byte for byte
- `beforeAll(fn)` of `bun test` does not start a `$` command that `fn` returns. Use `async` and `await`
- Nitro 3 writes a source map for each file in `_libs`, but with empty `mappings`

## Express, Koa and Fastify (adapters only)

- A layer of Express 4 keeps the `RegExp` of its path, and one of `router` 2.3 keeps the path itself. `router` 2.0 to 2.2 only keep a function that matches it
- In Express 5, each router has a prototype object of its own, and the class is behind it. Look for the methods by walking up
- Express counts the parameters of a function to tell an error handler from the rest. A stand-in needs the same `length`
- `req.route` stays set after the route called `next()`, so it does not say which route is running
- `new Error()` keeps 10 stack lines, and each layer of Express already takes several of them. A function of ours around each one hides the code of the app
- Express 4 ignores the `Promise` of a handler. An error in it reaches no error handler
- `koa-router` 14 does not run what `router.use()` got when the prefix of the router has a parameter
- `koa-compose` returns one function and does not say which ones are inside. It reads the list of functions again for every request, so the app can change it while it runs
- `@koa/router` and `koa-router` 10 to 16 set `ctx.matched`, then `ctx.router`, then join `layer.stack` of what matched and call the first function, all in the same turn. Since 16, middleware for all paths that did not match can run too, and `exclusive: 'specificity'` picks the route with the fewest parameters
- `@koa/router` 14.0.0 and `koa-router` 14.0.0 answer 500 to everything when a route has the path `''`
- `koa-mount` sets `ctx.mountPath` before it shortens `ctx.path`. It puts the path back for what comes behind it, but `ctx.mountPath` stays
- Koa 2 never answers `throw undefined`
- Fastify calls some hooks from inside others, although they come after one another. It shows an error to the `onError` hooks after the function that threw it has settled
- Bun does not count the size of an answer when `writeHead` got the length and `write` and `end` follow. With Fastify 5.0.0, which does that, the size is missing there
- Fastify copies the hooks of a route when the app starts, and not when the route is added. A plugin can still add a guard to the list in the options until then, so replacing that list earlier loses the guard
- Plugins such as `@fastify/websocket` replace the handler in their `onRoute` hook, and the name of the function that the app wrote is gone after that
- `reply.send()` throws into the caller when the answer can't be turned into JSON. As soon as the app has one `preSerialization` or `onSend` hook, the error goes to the error handler instead, so an SDK can't add such a hook unseen
- An `onError` hook does not hear about errors that the handler of unknown routes or another error handler throws
- `@fastify/express` gives every response a `headersSent` of its own that is always false. `isAnswered` in `packages/sdk` asks the getter of `node:http` instead
- Fastify answers a path that it can't decode with a 400 before any hook, so such a request has no route
- `@fastify/otel`, which Sentry uses, puts a function named `handlerWrapped` in place of every handler when it was set up first
- With an `async` `validatorCompiler`, a hook that refuses and answers at once can crash the process without the SDK. With the hooks of the SDK before it, the caller gets a 500
- Elysia 2 does not answer `HEAD` for a `.get` route. Gradle asks with `HEAD` before it downloads, so the receiver has a route for it

## Next.js (adapter only)

- It answers every error that is thrown with 500, whatever `status` the error has
- It ignores nothing that OpenTelemetry offers globally: it writes `http.route`, `next.route` and exceptions on whatever span is active, also ours
- After the proxy it reads the trace back from the headers into an empty context. What was in the context before is gone
- When `proxy.ts` throws, it answers 500, then tries to answer once more and sets `statusCode` to 404. Node.js keeps what was sent in `_header`, and Bun doesn't, so there the request has status 404
- It prints "Ready" before it has run `instrumentation.ts`
- It calls `require` for its manifests several times in every request. The hook of `@opentelemetry/instrumentation` looks up the file of every `require`, which took about 0.2 ms of each request, so `packages/sdk/src/libraries.ts` has a small one of its own that only looks at `pg` and `ioredis`
- It needs `typescript` to build an app in TypeScript, and finds one through `NODE_PATH` too
- With `cacheComponents`, `Date.now()`, `new Date()`, `Math.random()` and the functions for random bytes stop a page that is made in advance. `performance.now()` does not. `next build` never calls `register`, so this only shows on a running server
- It patches `console` for that before the app starts, and says that a later patch is on its own
- `onRequestError` comes twice for a page that is made again
- 15.5 ends with `process.exit(0)` right after a signal, so the last metrics are lost there. 16 waits
- `next dev` runs its server in a child process, which stays when the parent gets SIGKILL. It also writes an `AGENTS.md`, unless `agentRules` is false
- Turbopack writes source maps with sections, which `SourceMap` of `node:module` does not read on Bun. Its own maps say where files were when Next.js itself was built
- `outputFileTracingIncludes` did not reliably add source maps to the standalone output with Turbopack, so our README copies the folder
- `AsyncLocalStorage.exit` of Bun calls `run(undefined, ...)`, so whoever wraps `run` gets those calls too
- 16.5 copies a page that was made in advance into `.next/server/route-cache` when someone first asks for it, and writes over files that are there. Two servers that share one `.next` can so read half a file and make the page again, with `x-nextjs-cache: MISS`. Tests that compare apps give each one a copy of the build

## Go

- The default logger of `log/slog` writes through the package `log`, and `slog.SetDefault` makes `log` write to the new logger. Put a handler around the default one and both wait for each other without end
- `runtime/pprof` has no function that reads the labels of the running goroutine. Other packages reach `runtime_getProfLabel` with `go:linkname`, which Go promised to keep for them
- `database/sql` asks a driver with type assertions what it can do. A type that stands in front of one says yes to everything, so it has to answer for whatever is missing in the way that `database/sql` would have. Go 1.27 added `RowsColumnScanner`, which only a file with a build tag may name
- A goroutine that panics ends the process without running anything else. `debug.SetCrashOutput` writes what Go prints to a second file
- `go get` asks the servers in `GOPROXY` one after another, and with `|` between them it goes on after any error. The receiver has to come first. With the public proxy in front, the first adapter still installs, but a second one fails, because the module cache then has a list of versions without ours
- The checksum database is asked for every public module path. `GONOSUMDB` leaves one out
- Gin has no public way to see the functions of a request one by one. `c.Handler()` gives the last of the chain. Since 1.13, `Recovery` also calls `c.Error`
- chi joins middleware as soon as it gets it. One that is mounted has to stay a `*chi.Mux`, or both do not agree on what a route is
- The writer that chi has for middleware, `middleware.WrapResponseWriter`, is not the same as the one below it. It has no `CloseNotify`, hides the error of a flush, and after `WriteHeader(0)` it swallows the 500 that comes next, so the caller gets an empty 200
- `NotFound(nil)` gives a chi router back its default page. A function around `nil` breaks every unknown route
- `Find` of chi adds each pattern that it finds to the context it is given, so never give it the one of the request
- Gorilla Mux calls the outer function of each middleware for every request, and gives it `nil` for a route without a handler. `Walk` never ends when a router is inside itself, unless its function returns `SkipRouter`
- `http.MaxBytesReader` closes the connection only when it gets the writer of `net/http` itself, by a method that no other package can have
- `net/http` holds back what an app writes until it has 4 KB or someone calls `Flush`. But with `io.Copy` into its writer on HTTP/1, it sends everything as soon as it has copied 512 bytes
- Go closes a connection that nothing in the app holds any more, such as a WebSocket that a handler forgot to close. Whoever keeps it in a list, or only its writer or `syscall.RawConn`, prevents that
- `http.ServeMux` writes the pattern and the values of the path into the request that it gets, partly into private fields. Whoever has another copy finds neither. `mux.Handler(r)` gives the handler and the pattern without running anything
- Two `http.HandlerFunc` can't be compared, not even as an `any`. Go panics
- `request.WithContext` makes a copy. `net/http` deletes the temporary files of an upload only when the form is in the request that it made itself, so they stay on the disk when a handler parsed the copy
- Echo 5 writes the route into `Pattern` of the request, for middleware of `net/http` around it. Since 5.3 a group with middleware also gets routes for unknown addresses
- Echo 5 puts all functions together again whenever one is added, and asks those of `Pre` last. A context keeps the logger that the app had when it was made, also when the app gets another one
- Fiber reuses the memory of a request. A text from `c.Params()` changes after the request, so copy it. A route for all methods is copied for each one, and the copies share one list of functions
- A `fiber.Ctx` is a `context.Context` that serves another request after this one, so `context.WithoutCancel(c)` reads the values of a stranger. go-redis opens connections in the background with the context it was given, and that is a race without the SDK too
- Fiber forgets a context that was set with `SetContext` when it releases its `Ctx`, also when that context belongs to an app around it. A new list in `route.Handlers` is not seen by an app that has copied the route before, so starting one app while another one serves the same routes is a race of the app itself
- Fiber puts functions of the same path that are registered one after another into one route. `/*` and `/` match the same requests and stay apart
- After a timeout, `c.IsAbandoned()` is true and the slow function still uses the context. Reading or setting anything in it is a race
- Since Fiber 3.8, the OpenAPI middleware reads the names of functions from the private field `docHandlers` of a route, so whoever wraps the functions has to set it
- `conn.Config()` of pgx copies every setting. Calling it for each query costs more than the measuring
- `http.Request.WithContext` makes a copy, and `net/http` deletes the uploaded files of the original only. A middleware that calls it before the form is read leaves every file over the limit in the temporary folder
- `gin.HandleContext` empties `c.Errors` and `c.Keys` in the middle of a request, and the functions of the first route go on afterwards
- `strconv`, `time`, `encoding/json` for numbers, Sonic, jsoniter and goccy/go-yaml put what the caller sent into their errors. `message.go` hides it
- go-redis sends `HELLO` and other commands of its own through the hooks when it opens a connection, inside the request that needed it. It asks for `CLIENT MAINT_NOTIFICATIONS`, which most servers refuse, and goes on without it
- A method as a value, such as `h.Create`, is a function that the compiler wrote. Its name ends with `-fm` and its file is `<autogenerated>`. Go can't look up a function by its name, but those of a package are next to each other in the program
- A function inside another one is called `main.main.func2`, with a number that changes when code around it does. The body of a loop over an iterator is one too, and ends with `-range1`
- The batch processors of OpenTelemetry for Go export one batch at a time and wait for it, so a slow network limits them to one batch per round trip. The one for spans drops new ones when its queue is full, the one for logs the oldest. The count is only in a log that nobody sees
- `slog.SetDefault` makes the package `log` write into the new handler. The first default handler writes with the package `log`, so a handler that leads back to it waits for itself for ever, as in `slog.SetDefault(slog.With("app", "shop"))` after something else became the default
- Go ends a process that writes to a closed terminal or pipe, when it writes through `os.Stdout` or `os.Stderr`. Writing to their file descriptor by hand only gives an error
- The exporters read `OTEL_EXPORTER_OTLP_COMPRESSION`, also when their HTTP client compresses. Vittas can't read what was compressed twice, so the SDK turns it off in the options
- An `http.Client` follows a redirect with the headers of the first request, also with those that hold a key, when the host is the same or a part of it. With 301 and 302 it turns a POST into a GET without the body
- gqlgen calls `InterceptResponse` for a query that does not fit the schema too, with an operation that is `nil`
- `runtime.NumCPU` does not know the limit of a container. `GOMAXPROCS` does since Go 1.25, but is at least 2, and an app can set it. So `processors.go` reads the limit from the files of Linux

## FastAPI, Django and Python

- A library that was compiled, such as SQLAlchemy since 2.1, has no folder in front of its files in a stack: `sqlalchemy/engine/_result_cy.py`. Python has the whole path of every file that it reads itself
- uv keeps a package from a folder that it has built once. `uv sync --refresh-package vittas` builds it again
- FastAPI asks a function whether it is a coroutine or a generator, and uses it as a key for `dependency_overrides`. A wrapper has to be of the same sort, and equal to the function. How it asks has moved twice since 0.115
- FastAPI measures requests by itself since 0.142 when a `TracerProvider` is set
- `contextlib.contextmanager` takes several times longer than a class with `__enter__`, and adds two lines to every stack
- Frameworks clear the stack of an exception after they made an answer from it, and Celery before it says that a task failed. Read it while the exception is handled
- gunicorn 23 loses the signal to stop for a worker that it started a few milliseconds before, because that one still has the handlers of the main process. It then waits for `graceful_timeout`, which is 30 seconds, and ends the worker by force. That happens without the SDK as well (1 of 160 stops under load), and somewhat more often with it, because starting its threads takes about 5 ms. The worker has not answered anything yet, so nothing is lost
- uvicorn sends SIGTERM to itself again when it has stopped, so nothing in `atexit` runs. Processes of `multiprocessing` have a list of their own at the end, and uWSGI calls one function, `uwsgi.atexit`
- uvicorn writes the address of every WebSocket, with its query string, to `uvicorn.error` and not to `uvicorn.access`
- Since 3.14 Python runs each thread in a context of its own, and has left that one when it calls `threading.excepthook`. Before, both ran in the same context
- Python frees a task that failed in the middle of anything else, such as another request, and only then tells the loop about its exception. `Task.get_context` is new in 3.12, and uvloop keeps the context of a callback to itself
- python-socketio runs every event in a thread of its own, and an exception in one of them ends that thread
- Daphne sends the headers of an ASGI app with the first part of the body, and uvicorn, Hypercorn and Granian as soon as they have them. A server for WSGI always waits for the first part that is not empty
- uWSGI does not tell Python that it copies the process, so `os.register_at_fork` runs nothing there. `uwsgi.post_fork_hook` does, and `uwsgidecorators` replaces it with its own list, `postfork_chain`
- uWSGI copies the lock of the interpreter as it is, so a thread that waits for it while the process is copied leaves the copy waiting forever, in about 2 of 30 starts
- uWSGI calls `uwsgi.atexit` only in workers that are idle when it stops
- `wsgi.file_wrapper` of uWSGI is a function and not a class, and what it returns has to reach uWSGI unchanged, or the whole file is read into memory
- uWSGI prints every exception through `sys.excepthook`, so there it says nothing about the end of the process
- Django makes an answer from an exception in every middleware, so none of them sees one. Only `response_for_exception` does
- `str()` of the `Resolver404` of Django lists every route of the app, which takes over a millisecond with 200 routes
- Django gives a signal the receivers that are still alive, and forgets one when nothing else holds it. A function that points at itself, also through an attribute, stays until Python looks for circles
- Over ASGI, Django 5.2 holds on to every request until Python looks for circles, and Django 6 to those that crashed. The middleware for users does it too, so a test for memory leaves it out
- A server for WSGI checks the type of what `wsgi.file_wrapper` made, so nothing can be put around that
- `psycopg.connect` is a method that is bound when psycopg is imported, so replacing `Connection.connect` does not change it. `sql.as_string` is missing in psycopg 3.2.1
- The pool of asyncpg can't be weakly referenced
- Sentry replaces `run` of a thread by an object that calls `run.__func__` when there is one, so what we put there has to be a method
- `sentry-sdk` fails with the current Strawberry before 2.30
- A task of Celery with a time limit that ends in the middle of a query of psycopg can fail with `another command is already in progress`, just as often without the SDK
- gevent copies the running greenlets with a fork. One that ends in the copy makes `threading` print a `KeyError`
- Celery needs kombu to accept the version of `redis`, which it only checks when a worker starts
- Celery hands the arguments of a task to `logging` in `extra={"data": ...}`, where its own format never shows them
- `asyncio.wait_for` runs what it waits for in a task of its own before Python 3.12, so context variables that are set in there are gone after it
- Older versions of Starlette, such as the one that FastAPI 0.115 comes with, give middleware the rest of the app by its name, `app=`. Later ones give it as the first argument
- FastAPI reads the parameters of a dependency with `inspect.signature`, which asks `__class__`. What stands in for a class must not say that it is one
- `sys.getrefcount` tells whether anything besides its class holds on to a method. The usual number is different in each version of Python, so `_fastapi/services.py` measures it at the start
- An exception holds its stack, and the stack holds all variables. Keeping one in an object that a variable leads to makes a circle, and a request with large data stays in memory until the garbage collector runs
- `queue.SimpleQueue.put` and `_thread.lock` can be used in a signal handler. `threading.Condition`, `Event` and `queue.Queue` can wait there for a lock that the interrupted code holds
- `logging`, and the usual handler that passes its lines to Loguru, find the caller of a line by the file name of each frame. So a function that goes around `logging` has to look as if it were in its file
- A `gc` callback can run while the library of the metrics holds its lock. It may only write down what it saw

## Flask

- Flask holds on to a request that had no route or that crashed until Python looks for circles, also without the SDK. `routing_exception` leads back to the request
- Flask-RESTful puts its own `handle_exception` on the app, and keeps the one that it found there. It still calls `log_exception`
- Flask-RESTful 0.3.10 fails with Flask 3.2, which is not released yet. That version also gives its context to its methods, and redirects with 303
- An app with `app.run(debug=True)` is loaded twice, and the first process only watches files. `WERKZEUG_RUN_MAIN` tells them apart
- Flask-Sock keeps the request open for as long as the socket, and its view asks for the next message itself, so nothing else tells where a message ends
- Flask-SocketIO sometimes answers a caller that polls and was refused only after 25 seconds, at the next ping, also without the SDK
- The order of the methods in `Allow` differs from one start to the next, because Werkzeug keeps them in a set
- Werkzeug's development server writes the address of every request, with its query string, to the logger `werkzeug`, which also has what the server says about itself

## OpenTelemetry for Python

- Making protobuf objects for each attribute takes longer than measuring a request. Attributes are mostly the same, so `_send/encode.py` keeps their bytes
- Its spans take a lock for every attribute and are copied when they end
- A counter remembers one exemplar. A `View` with another reservoir changes that
- Its exporters log every failure, drop a batch after a few tries, and try again for longer than an app wants to wait when it stops. So the SDK sends by itself
- Metrics keep counting from the numbers of the original in a copy of the process. A new `MeterProvider` in the copy starts at zero
- `trace.set_tracer_provider` works once. The SDK only calls it when the first request comes, so an app can set its own up after `vittas(app)`

## Spring Boot

- Tomcat gives a listener that was added in code a context that refuses to look at the filters. A `ServletContextInitializer` may, but Boot sorts those by type, so a plain one runs before every filter that is a bean
- Jetty refuses `getFilterRegistrations` for listeners that were added in code, and `FilterHolder.getFilter()` is empty until the server starts
- After an error in an asynchronous request, `isAsyncStarted()` of Tomcat throws in `requestDestroyed`
- Tomcat writes an exception to its log after the last filter. Jetty tells listeners that a request has ended before it makes the page for an error, and before that line of its log
- Spring Security puts its `FilterChainProxy` into another one. With Micrometer, the filters are also inside a decorator that names them by their class
- Spring calls a private method with `@Scheduled`, `@EventListener` or `@KafkaListener` on the class that stands in for a bean, where every field is empty
- Spring runs a `suspend` function of Kotlin behind a proxy with `Mono`. It starts later, and does not end with its caller
- Spring Boot reads the metrics of HikariCP from the private field `pool` of the `HikariDataSource`, so an object in its place needs it too
- With `@EnableWebSecurity(debug = true)`, a `DebugFilter` is around the filters of Spring Security as well. Only the innermost filter has the list
- `LazyConnectionDataSourceProxy` and Hibernate open a connection when someone asks for its address, so ask with the first query and not with the commit
- `HandlerMethodReturnValueHandlerComposite` looks whether a handler is an `AsyncHandlerMethodReturnValueHandler`, so an object in its place has to be one too
- `spring.main.lazy-initialization` makes beans after the app has started. Whoever changes them once at the start misses those
- Java allows no class of others in its own packages, so CGLIB can't make one for `java.util.concurrent.ThreadPoolExecutor`
- An `ExecutorService` that is a bean makes Boot leave out its own executor, so `@Async` then runs on the threads of the scheduler
- A client with an interceptor keeps every body in memory. A `ClientHttpRequestFactory` around the real one does not
- `HikariDataSource.getPoolName()` is empty until the pool opens its first connection
- Lettuce tells a listener about another exception than the one that the caller gets, and only connections that were opened after `addListener` have it
- Lettuce gives the app its answer before it tells a listener, so the next command of a thread can start before the listener hears that the last one ended. `isDone()` of a command is right at once
- Kafka closes the headers of a record once it is sent, so they have to be added before
- Spring logs an exception of a STOMP method and goes on. Without looking at the log, nobody notices
- RabbitMQ 4 refuses a queue that is neither durable nor exclusive
- Jackson 3 refuses a missing number for a primitive field, where Jackson 2 used 0
- The message of a refused connection is different for every client. `Unreachable` in the SDK makes them the same
- Boot 3.5 with the OpenTelemetry starter needs the BOM of that starter before the one of Boot, or its classes do not fit together
- Maven and Gradle both keep a repository in the file of the app. Maven also replaces every `http` address except `localhost` with one that it blocks. A mirror in `settings.xml` with the same ID and `<blocked>false</blocked>` allows one address
- `getProcessCpuLoad` of Java counts from the last time that anyone in the process asked. Micrometer asks as well, so the SDK works out the share from `getProcessCpuTime`

## OpenTelemetry for Java

- `GlobalOpenTelemetry.set` throws when it is called twice, so a library that takes the place first keeps the app from starting
- Logback removes every appender when it reads its settings again, and Log4j makes a new configuration. Both tell a listener
- `GlobalOpenTelemetry.set` throws when something was set before, and does nothing without a word under the agent
- The agent copies the current span whenever a context is attached, and does not know a `Span` class of someone else
- A scope that is closed while a newer one is open does nothing. The older context then stays on the thread, and the agent takes the next requests for a part of it
- The agent measures every `java.net.http.HttpClient`, also the one of an SDK. Its code has no switch to leave one out, but it records nothing below a parent that is not sampled
- Its exporters log every failure through `java.util.logging`, and newer ones send metrics about themselves
- Version 1.49, which Boot 3.5 has, sends with threads that keep the process alive. An app without a web server then never ends

## .NET and NuGet

- `dotnet add package` asks **every** source in `nuget.config` for the versions of the package, also for one that `packageSourceMapping` says comes from elsewhere. A source without `RegistrationsBaseUrl` stops it with an error, so ours has one with a single entry. NuGet keeps the answers for 30 minutes, until `dotnet nuget locals http-cache --clear`
- NuGet keeps every package that it has seen in `~/.nuget/packages` by its version. Building the same version again changes nothing for an app until that folder is deleted
- Serilog replaces the `ILoggerFactory` of ASP.NET Core and ignores `AddProvider`, unless it was added with `writeToProviders: true`
- ASP.NET Core gives a request an `Activity` only when a logger or someone else listens. Listening changes `traceId` in the `ProblemDetails` of an app that has no logger at all
- `ActivityContext.IsRemote` of a parent, as RabbitMQ.Client sets it, depends on settings of the whole process. A parent from outside is known by `Activity.Parent == null`
- MassTransit reads `Activity.Current` between its own steps. Someone who listens to it and takes its activity away breaks the steps after it
- Exceptions of StackExchange.Redis go on with the next command and its key, and those of MongoDB with the state of every server. Both are different each time, and the key can be about a person
- `EF Core` wraps an outage in `InvalidOperationException: An exception has been raised that is likely due to a transient failure`. Only the exception inside says which server it was
- `Activity.HasRemoteParent` is false in a request of ASP.NET Core that came with a `traceparent`. It is one when it has a `ParentSpanId` and no `Parent`
- `Activity.Stop()` always makes the one that was current when it **started** current again, also when another one has started since and still runs
- An `Activity` that .NET makes for a listener of `DiagnosticListener` has a source without a name. One that an `ActivityListener` asked for has the name of its source, also when a sampler said no
- .NET 11 sets a second bit in the flags of a new trace, which says that its ID is random. So a header ends with `03`, and not `01`
- The compiler of Native AOT finds more than the analyzers in `dotnet build`. It follows a `Type` through a `Lazy`, and they don't
- The image of SQL Server 2025 sometimes crashes in a part of its own while it starts for the first time. Its data folder is then half written, so starting it again only works with an empty one, as `--tmpfs` gives it
- `HotChocolate.AspNetCore` adds `global using HotChocolate` to the project, whose `Path` is not the one of `System.IO`. `HotChocolateImplicitUsings` turns that off
- `AddValidation()` of .NET 10 writes the 400 of a minimal API from inside of its filter, and tells nobody which fields were wrong
- When a caller is gone, Kestrel cancels `RequestAborted` on another thread. What reads from a WebSocket can throw before that, so the SDK looks at the socket of the connection as well

## Laravel and Composer

- An exception of PHP's own functions, such as `json_decode`, has the line that called it as the place where it was thrown, and the function itself as the first call of the stack
- Laravel 12.0.0 does not run any command with `symfony/console` 7.4, which came out later, and `--prefer-lowest` takes a version of `guzzlehttp/promises` that breaks `Http::pool()`. So the oldest version is tested with `symfony/console` 7.3 and everything else as new as it can be
- Middleware of a route can't be a function that is written in place, only a class, a name or a group
- Laravel has no event for a query that failed. Version 12.0 has none for connecting again either
- `ConnectionEstablished` comes again for the same connection after `DB::reconnect()`, and Octane does that before each request. A `beforeExecuting` callback that is added there every time runs once more with each of them
- `Kernel::setGlobalMiddleware()` also gives the router the groups and aliases of the kernel again. What a package told the router itself, such as with `Route::pushMiddlewareToGroup()`, is lost, also when it is a guard
- `$app->booted()` callbacks run before the event `bootstrapped: BootProviders`, so a listener of that event comes after what packages still add there
- `Request::getPathInfo()` remembers its answer, so calling it early makes a later change of `REQUEST_URI` do nothing
- `TransactionCommitted` comes after everything that waited for the commit has run, not right after the commit. When one of those throws, it never comes. What waits runs in the order of the transactions, those inside first
- `RedisManager::enableEvents()` turns the events of Redis on for everyone who listens, not only for the caller
- `JobProcessed` comes while the alarm of the job's `timeout` still runs. A listener that takes long gets the worker killed after the job has succeeded
- `DatabaseQueue::bulk()` and the one of SQS make payloads without the events `JobQueueing` and `JobQueued`
- `Mailer` asks `MessageSending` listeners with `until()`, so the first one that returns anything keeps the ones after it from running
- `Artisan`'s `Kernel::all()` creates every command of the app that has no `#[AsCommand]`, and runs their constructors
- PHP crashes when it frees a list of objects that is linked a few hundred thousand deep
- `queue:work` does not say that a job ended when it can't write to `failed_jobs`
- A `TypeError` names the file and line of the caller in its message, so the same mistake would be another issue on every server and after every edit
- Since PHP 8.4, the name of a closure has the path and line where it is written. The name of a class without a name always had
- Composer asks for HTTPS even on `localhost`, unless `secure-http` is `false`. It completes an address that starts with `/` only in `mirrors`, not in `dist.url`, which since 2.11 has to be a full address. In a mirror, `%version%` is the one that Composer made of it, such as `0.8.0.0`, and `%prettyVersion%` the one that people see
- `fpm_get_status()` ends the process with a crash when another one holds the list of the pool. On PHP 8.3.6 of Ubuntu 24.04, 391 of 400 requests that called it, 8 at a time, had no answer. PHP fixed it in three steps, the last in 8.4.28 and 8.5.13, and 8.2 and 8.3 did not get that one. Its numbers of active and idle processes are also wrong for a moment, while the state of each process in the list is right
- `curl_share_init_persistent`, new in PHP 8.5, keeps a connection open from one request of PHP-FPM to the next
- `pcntl_fork` copies the handles of curl with their open connections, and functions for the end of the process run in every copy

## TanStack Start

- An error from a loader that crosses from the server to the browser only keeps its `message`. `src/start.ts` registers a converter for `ApiError`
- A page whose query fails while hydrating logs a "concurrent rendering" message in the console. The page still works
- Vite needs `optimizeDeps.exclude: ['bun']`, or it can't find the builtin in dev
- Loaders of a parent and a child route start together. Redirecting to the right project is therefore in `beforeLoad` of `_app`, or child pages would fetch before the project is known
- It has no server of its own for production. `apps/web/src/http-server.ts` adds what every answer needs: compression, limits, headers and files that browsers keep
- Its own server entry prints every error as text over many lines, also when a browser leaves before it has its answer. Ours, `src/server-entry.ts`, lets them through to `http-server.ts`
- While a page renders, only the answer of the page reaches the browser. `lib/api.ts` passes on cookies that the API sets, and `lib/page-status.ts` the status. The router itself only knows 200, 404 and 500
- `CompressionStream` of Bun keeps a small part until more comes, so a page would no longer stream. `createGzip` of Node.js with `Z_SYNC_FLUSH` sends every part right away
- Answers to a request from another site are not compressed. Otherwise that site could put guesses into an address and tell from the size of the answer when one matches a secret on the page (BREACH)
- `limitRequestBody` of srvx returns a request that can't be cloned, which Better Auth does. The server therefore reads a small body first and makes a new request of it
- `request.ip` of srvx is only on the request that came in, and not on a copy of it
- `trustProxy: true` of srvx takes the first address in `X-Forwarded-For`, which the caller can write. It can name single proxies but no network, and the address of a proxy in Docker changes. So `server/client-address.ts` decides who called
- In dev, every change to server code opens a new pool of PostgreSQL connections and leaves the old one open. After an hour of edits the API answers 500 with "too many clients already". Start `bun run dev` again
- When a route has a `notFoundComponent`, it takes the place of that route for everything missing below it. `defaultNotFoundComponent` only counts when no route above has one. For an address that no page has, such as `/settings/nope`, the route itself still renders, and its `notFoundComponent` takes the place of its outlet, without any props. So the one of `_app` only brings the shell when the prop `isNotFound` is there. With the shell in both cases, it renders itself without end
- `isNotFound` of the router only looks at the property with that name, so `ApiError` has it and keeps its message and status

## React Compiler

- It runs as Rust code from `oxc-transform-react`, turned on with `compiler` in `apps/web/vite.config.ts`. The React plugin still calls this experimental. If a release breaks it, remove the option and the app works the same, only with more rendering
- A component it can't compile is skipped, not broken. The build prints a warning with the reason, because `logDiagnostics` is on
- It reuses a result until its inputs change. A helper that reads the clock keeps its first answer, and there is no warning for it. That is why times such as "5m ago" go through `<Ago>`
- Only the code for the browser is compiled. The server renders each page once, so there is nothing to reuse
- The JavaScript grew from 487 to 551 KB compressed, over all pages. Moving through a trace of 1,000 steps with the arrow keys went from 90 to 72 ms for each key
- It skips every component that uses `useVirtualizer` or `useWindowVirtualizer` from TanStack Virtual, because their result changes without React knowing. The timeline is the only long list and all its rows have the same height, so it uses our own `useVisibleRows`. If a list with rows of different heights comes along, TanStack Virtual is worth the exception
- It skips a component that takes a value out of an object by a computed key while destructuring, as in `const { [name]: value } = values`, and says `Expected value kind to be initialized`. Read `values[name]` instead
- TanStack Table 9 and TanStack Form compile. Table 8 did not

## TanStack Table 9

- The result of `useAppTable` changes with its data and state, but rows, columns and headers keep their identity. The compiler skips a component that only gets one of those, and it then shows an old sorting. Read values such as `column.getIsSorted()` where the table itself is a prop, and pass them down
- `data` needs the same fallback every time. A new `[]` on each render builds every row again
- Only registered features and functions are in the bundle, so a new filter or sort function also has to be added in `data-table.tsx`

## TanStack Form

- A field for a file has no `value`, only `onChange`. The browser does not let a page choose a file
- `isDefaultValue` compares with the values from when the form last changed. New `defaultValues` alone don't update it, so a form that stays open after saving calls `formApi.reset(value)`

## Better Auth

- It works with Drizzle's relations v2 through the adapter. The database creates IDs with `generateId: false`
- It only checks the origin on its own routes, and turns the check off when `NODE_ENV=test`. The whole API uses `apps/web/src/server/origin.ts` instead
- Never set `allowedHosts: ['*']`, because it lets anyone fake the host
- Changing the secret ends every session. Our invite links are signed with the same one, so they stop working too
- The OAuth plugins add a signed query to the address of the sign-in and consent pages. TanStack Router writes a query again in its own way, which breaks the signature, so pages get the whole query as one value
- A client only gets a refresh token when it asks for `offline_access`. The standard tells MCP servers not to name that scope, so many clients never ask. `stayConnected` in `mcp/oauth.ts` adds it
- The signing keys of the JWT plugin are encrypted with the secret. After the secret changes, every token request fails, because the plugin still picks the old key. `usableKeys` in `mcp/oauth.ts` leaves it out
- `requireMcpAuth` only accepts the type of an instance with `verification.storeInDatabase: true`. Without secondary storage the option changes nothing
- `getSession` makes a session longer in the database, but the cookie in the browser only gets longer when its `Set-Cookie` is passed on. The guards do that
- It prints failures as text over many lines. With `onAPIError: { throw: true }` they reach the `onError` of our app instead, which answers and logs them like the rest
- Its limit on how often someone tries only covers its own routes, and is off unless `NODE_ENV=production`. `atMost` in `guards.ts` does the same for ours and for signing in, with `getIP` from `@better-auth/core/utils/ip`
- `getIP` believes an `X-Forwarded-For` with one address in it, whoever sent it. `ipAddressHeaders` in `auth.ts` names the header that only `http-server.ts` sets. It counts a whole IPv6 network, a /64, as one address
- By default every signed-in user can create and edit OAuth clients. `clientPrivileges: () => false` closes that

## age-encryption

- `setPassphrase` and `addPassphrase` run scrypt without giving way, so nobody else gets an answer for a third of a second or more. `transfer/password.ts` does the same with the `scrypt` of `node:crypto`, which runs on another thread
- Bun has no `chacha20-poly1305` in `node:crypto`, and TypeScript doesn't know the one in `crypto.subtle`. So the key of a file is locked with `@noble/ciphers`, as in the library

## Drizzle v1 RC

- Use `snakeCase.table` and `defineRelations`. Conditions are objects: `where: { projectId }`
- `getSQLType()` of an array column returns the type of its members. `column.dimensions` tells whether it is an array
- `defaultNow()` uses the database clock. To compare with the time of the process, insert `new Date()` yourself, or a new row can seem to be in the future
- `drizzle-kit generate` asks whether something was renamed or created. Without a terminal it ends with `missing_hints`. Answer with `--hints '<json>'` as the message says
- `.array().$type<T[]>()` gives a list of lists, because `$type` replaces the type of the members. Write `integer().$type<T>().array()`
- The migrator runs every migration of the folder that is not in the table yet, by name and not by time, so a folder with only some of them makes an older schema
- A condition whose value is `undefined` makes the query fail and is not skipped. Add it with `...(value && { value })` or `value ?? EmptyFilter`
- All migrations that an installation is missing run in one transaction, and PostgreSQL can't use a value of an enum in the transaction that added it. So a migration compares an enum as text, such as `"metric"::text = 'down'`. The kept exports in the tests of imports find this, because they start from old versions

## AI SDK 7

- `Output.object` of an `openai-compatible` provider only enforces the schema with `supportsStructuredOutputs: true`. Without it, the schema is just a request in the prompt
- Models the library doesn't know yet get a short `max_tokens`, so answers are cut off halfway. We set `maxOutputTokens` in `connectModel`
- Warnings are printed straight to `console`. Turn them off with `globalThis.AI_SDK_LOG_WARNINGS = false`

## ClickHouse and hypequery

- hypequery logs every query by default. We turn that off in `packages/clickhouse`
- It can't insert in batches, so the writer uses `@clickhouse/client` directly
- `orderBy` only takes the name of a column. To sort by an expression, select it with `rawAs` under a name and sort by that name
- Times in a query have to go through `instant(ms)`, or the type doesn't match `DateTime64`
- Nested SQL is written with `compiled` and `param` from `packages/clickhouse`. hypequery's `rawQuery` is deprecated
- `param` only works in the template of `compiled` itself, not in SQL that was put together as text before
- `mapSubtract` and reading a map by its key refuse decimal keys, so the bounds of histogram buckets are text
- The client for ClickHouse gives up after 30 seconds, while an INSERT goes on in the database. The limit is for the whole client and not for one call, so `connectClickHouse` has a second one for storing
- A question also goes on in the database after the client gave up, and a page that reads again adds one more. So `query` sends `max_execution_time`, a little below the limit of the client. `client` doesn't, because an export takes as long as somebody reads it. When it is reached the API answers 422 and not 500, because pages ask again by themselves after a 5xx. Migrations have no limit at all (`NO_TIME_LIMIT`)
- ClickHouse 26 turns `async_insert` on by default. We batch ourselves, so the write command turns it off
- A table with `non_replicated_deduplication_window` drops batches with the same content when no token is sent, so our `insert` always creates one
- Text cut in the middle of an emoji becomes JSON that ClickHouse rejects, together with the whole batch. `cleanText` in `packages/contracts` mends it where it comes in, so call `toWellFormed()` after cutting a text anywhere later
- PostgreSQL refuses a NUL in any text or JSON, while ClickHouse stores it. A row that is copied from one to the other then fails with everything next to it
- One insert may touch at most 100 partitions, which are days here. Beyond that ClickHouse refuses the whole batch, every time it is sent again
- `insert` of `@clickhouse/client` only takes objects for `JSONEachRow`. `exec` takes text, and the connection is free again after `stream.resume()`
- `SimpleAggregateFunction(max, Tuple(...))` compares by the first field of the tuple. With the time first, it returns the whole row of the latest event. Renaming a field means changing the view too
- A column from a CTE in hypequery has to be selected with `rawAs('cte.column', 'column')`, or its type is unknown
- `in` with an empty list gives no rows in hypequery and `notIn` gives all of them, so no special case is needed
- `in` and `notIn` of hypequery send every value as a parameter of its own, and ClickHouse answers `Too many form fields` from 1,000 parameters in a query on. A list that grows with the data goes through `longList`, which sends one text. A text can have 128 kB, or about 3,000 IDs, so longer lists also need `batchesOf`
- `is.or` with an empty list throws in hypequery
- The default of a column in the sort key can be changed. Rows that are stored already keep the value they have
- `any` of a `Map` makes a query several times slower when it has many groups. Group by the `Map` in a later step, over fewer rows
- Query text is in `attributes`, which is slow to read. Count from the small columns first, then join only the rows that qualify. This is much faster
- Writing hundreds of single traces at once makes ClickHouse drop connections, so tests write in batches with `storeTraces`
- A materialized view with `byteSize(*)` counts a new column right away, but no column of its table can be dropped while the view exists (`ALTER_OF_COLUMN_IS_FORBIDDEN`). Drop the view, then the column, and create the view again in one migration
- `intDiv` rounds negative values toward zero, so data from before the range lands in the first bucket. Use `slotOf` in `queries/window.ts`
- `quantileTDigest` draws a line between fast and slow values. When almost 5% of the requests wait for a timeout, its p95 is a duration that no request had, and it changes with the order in which parts are merged. `quantileDD` stays within 1% of a real value and gives the same answer in any order
- `quantileDD` rounds down to a whole value, so from the fast end the p95 of 10 requests leaves out the slowest one. `quantile` and `percentiles` of `@vittas/clickhouse` count from the slow end over negated values, which gives what `quantileExact` gives for any number of requests
- The `-Resample` combinator returns `null` for periods without data when read as JSON, which gives the trend of every route in one query
- A changed TTL does not reach data that is already stored, unless `materialize_ttl_after_modify` rewrites every part. Each part keeps the date it got when it was written. We drop partitions ourselves, see [ADR 0039](decisions/0039-the-worker-deletes-old-days.md)
- `ALTER TABLE ... REMOVE TTL` fails on a table without a TTL, so `0009_retention_by_worker.sql` sets one first
- It refuses to drop a partition above 50 GB, unless the statement has `max_partition_size_to_drop: 0`
- Dropped data stays on the disk for 8 more minutes (`old_parts_lifetime`), but `active` in `system.parts` is off at once. Count only active parts, or the size limit deletes too much
- `system.query_log` gets two rows for every query. The worker alone fills 70 MB a day with them, so `log_queries_min_query_duration_ms` in our client leaves out queries under a second
- The `configs` section of `docker-compose.yml` lowers the memory use of ClickHouse and turns off its system logs, to fit a small machine
- ClickHouse answers an INSERT before the data is on the disk, and Linux writes it out up to 30 seconds later. After a power cut, more than 100 empty parts make it refuse the whole table for good, while `/ping` still says that all is well. `fsync_after_insert` and `fsync_part_directory` fix the first, and `max_suspicious_broken_parts` the second. Merges are still not waited for, because ClickHouse keeps what they were made of for 8 minutes. An INSERT takes 35 ms instead of 21 with it, measured with `bun run load-test`, and the receiver takes as many traces per second as before
- Docker keeps the whole log of a container unless it has `max-size`, and the image of ClickHouse also writes up to 10 GB of the same lines to a file inside
- Compose starts a container with `depends_on` only itself. When the machine stops before that, Docker leaves it at `Created` for good, whatever `restart` says
- Compose does not recreate a container when only the `content` of a config changes. The ClickHouse config is therefore also a label of the service, because a changed label does recreate it
- `ALTER TABLE a.t ATTACH PARTITION ALL FROM b.t` copies no data and does not run the views on `a.t`. Both tables need the same columns, keys and partitions, but defaults may differ
- A `MATERIALIZED` column is left out of `SELECT *`, `byteSize(*)` and `INSERT` without a list of columns
- `JSONEachRow` keeps everything when it goes out and in again, also states of aggregate functions. Only `nan` and `inf` need `output_format_json_quote_denormals: 1`, or they become `null`
- When a query fails after its first rows, the answer is still 200, and the error is at the end of the rows. The header `x-clickhouse-exception-tag` has the text to look for
- With both `build` and `image`, Compose pulls the image before it thinks of building. `docker-compose.override.yml` sets `pull_policy: build`, so a clone always runs its own code

## dagre

- It gives the center of a node, not its corner, and `width` and `height` of the whole graph are on `graph.graph()` after `layout`
- The points of an edge are the border of the first node, one point between every two columns, one in each column that the edge only passes, and the border of the last node. A curve through all of them wobbles, so `map-layout.ts` only uses the points inside columns
- Adding a dependency while the dev server runs makes Vite bundle the dependencies again. The first page load after that can log "Invalid hook call", because it has two copies of React. Reload the page

## Lottie

- We play Lottie files with `lottie-web/build/player/lottie_light`, which only draws SVG and is about 47 KB compressed. The player of dotLottie is about 530 KB with its WebAssembly, which it loads from a public CDN unless told otherwise. People host Vittas themselves, sometimes without internet
- A fill or stroke with a `cl` gets this class in the SVG, so CSS can color it. Only the SVG renderer does this
- The player writes into the data it gets, so `player.ts` gives it a copy
- The first layer is in front, unlike in SVG

## resvg

- It draws the letter after a Thai sara am (ำ) on top of it. The charts of the evaluation write it as its two parts

## Browser

- `navigator.clipboard` only exists over HTTPS and on `localhost`, so people who open the app by IP don't have it. Every copy button uses `useCopy`, which has a fallback
- `scroll-initial-target` opens a row of tabs that scrolls with the current one in view. Chromium ignores the `scroll-margin` of that tab, so the space next to it comes from `scroll-padding` on the row
- An element with `contain: layout` holds what is `position: fixed` in it. That is how the details of a step stay inside the panel of a request, although a drawer is made for the whole window
- `cn` drops a `leading-*` that comes before a `text-*` size, because the size brings its own line height. Write the size first

## Docker

- Database images start a temporary server during their first setup. A health check has to connect over TCP or by host name, or `migrate` starts too early
- Don't set `ulimits.nofile`. Machines with a lower limit can't start the container

## Reading files

- Reading many small files with `node:fs/promises` or a callback takes 5 to 15 times the CPU of `readFileSync`, on Bun and Node.js. For 1,000 files that is 160 ms against 10 ms on Node.js, so waiting for the disk costs less than not waiting

## OpenTelemetry for Node.js

- The SDK batches spans and sends them every 5 seconds, counted separately in each service. Parts of one trace can arrive up to 5 seconds apart even if they ended together
- The OTLP exporter only retries on 429, 502, 503 and 504. A 500 makes it drop the batch. It gives up after its timeout, and the error it leaves for one of these four doesn't say which one it was
- `@opentelemetry/auto-instrumentations-node/register` catches SIGTERM without ending the process. Test apps have to be stopped with SIGKILL
- It works on Bun with `bun --preload @opentelemetry/auto-instrumentations-node/register`, and shows all Express layers
- The `pg` instrumentation records a generic exception message. The database's real message is in the span status
- `pg-pool` calls back in the async context of whoever gave the connection back, so a query that waited lands in another request. `packages/sdk/src/pg.ts` calls back in the context of whoever asked for it
- `ioredis` publishes a command when it writes it, in the async context of whoever made it write, such as the first request with `lazyConnect`. `packages/sdk/src/ioredis.ts` writes it in the context of whoever made the command
- `Date.now()` in SDK 3 only has 1 ms precision, so short steps sort wrongly. We set the start time ourselves in `packages/sdk/src/clock.ts`
- `recordException` uses `error.code` as `exception.type` when there is one, so a PostgreSQL error has the type `23505` and not `DatabaseError`
- V8 names a function without a name after what it was called on, such as `Object.<anonymous>` for a handler of Fastify, and the callback of a timer `Timeout._onTimeout`
- A function that does `return promise` without `await` is missing from V8 stacks. So are all callers when a Promise has more than one listener, unless the second one is added after it failed
- A metric made before the app has set up its `MeterProvider` does nothing for as long as the app runs. Traces and logs don't have this problem. `counter()` and the others in `packages/sdk` wait for the start
- Exemplars are missing from `@opentelemetry/sdk-metrics`. The types of its views and readers don't know them, and the OTLP exporter never writes them. `packages/sdk/src/exemplars.ts` adds them to the JSON after the exporter made it
- OTLP writes trace and span IDs in JSON as hex, while the standard JSON of protobuf reads bytes as base64. `fromJson` accepts hex without a word and gives wrong bytes, so the receiver turns them back
- A page that starts a query on the server without waiting for it can be sent before the data is there, and then React says that the page doesn't match. Wait for `prefetchQuery` in the loader. It never fails
- A logger without a name is sent as `unknown`
- On Bun, `performance.eventLoopUtilization()` is always 0. `monitorEventLoopDelay` works on both
- A `PerformanceObserver` on Bun knows no `gc` entries. `v8.GCProfiler` works since 1.4, with `cost` in microseconds. Import `v8` as a whole, because an older Bun refuses to start an app that imports a name it doesn't have
- V8 may free all garbage in one major collection and do no minor one, and `gc({ type: 'minor' })` becomes a major one while a marking is under way. A test that needs a minor one calls `gc()` first. Both need `--expose-gc`, which Bun ignores
- The function of an `InstrumentationNodeModuleDefinition` has to return the module. Without it, whoever loads the module later gets `undefined`, while an app that had already loaded it still works
- pino reports its lines on the channel `tracing:pino_asJson:end` since 9.10. Older versions can only be read by replacing their stream
- The console transport of winston writes to the terminal without `console`, so its lines are only sent with `@opentelemetry/winston-transport`
- Express 5 calls the `listen` callback with an error when the port is taken. It doesn't throw
- The exporter drops a batch at once when `retry-after` is longer than what its timeout has left, so the receiver asks for 1 second
- The exporter keeps a process alive while it waits for its next try, and has no limit for opening a connection. Behind a firewall that drops packets, an app that was done ended after more than 2 minutes. That is why `packages/sdk/src/outbox.ts` sends by itself
- Work that is started in `beforeExit` makes the process go on, and then `beforeExit` comes a second time. An app that cleans up there would do it twice, so the SDK sends in `exit` from another thread
- `emit` copies its list of listeners first. One that is added while the event is sent only gets the next one
- Listening to `response` of a request from `node:http` keeps Node.js from throwing away an answer that nobody reads, and the connection is never free again. `close` of the request comes every time, but only when the other service closes the connection if the app listens to `response` and reads nothing
- `fetch` of Node.js gives up on a long answer that nobody reads once its `Response` is garbage, with a text as the error. Bun never does
- The text of `error.stack` is made when it is first read, on Node.js and Bun, and has the message of that moment in it. Reading it early takes later changes of the message out of every log
- A function can have the class of an `async` function and return anything, because decorators and `mimic-function` copy the prototype of the function that they stand in for
- Node.js follows a `Promise` to the callers of an error only while it has a single listener, and `await` of a `Promise` with another `constructor` calls its `then` in a later microtask
- `pg` calls methods such as `handleError` and `handleReadyForQuery` of a query that is an object of its own. A cursor or a query with a callback sends no `error` event without a listener for it
- `addHeader` of a request in undici adds a second header with the same name. The one that is there has to be changed in `headers`
- `unref()` on a socket only works once it is connected. Until then it keeps the process alive, on Node.js and on Bun

## TypeScript 7 and tsdown

- No `.d.ts` is created for files found through `node_modules`, even in the same workspace. That is why the adapters have `paths` in `tsconfig.json`

## Nodemailer

- It switches to STARTTLS by itself when the server supports it, and checks the certificate. An internal relay with a self-signed certificate therefore fails even if encryption was never asked for
- A bad certificate has the `code` `ESOCKET`, the same as a failed connection. The real cause is in `originalCode`

## react-email

- `Body` puts its background on a table cell inside it and not on `body`, and the cell doesn't get the one of `dark:`. The background of our emails is on a section of their own for that reason
- `Tailwind` only reads `className`. The `tdClassName` of `Section` is ignored
- `Tailwind` turns classes into inline styles, except `dark:`, which it writes into a `<style>` with a media query. Gmail ignores that query, so an email has to be readable in the light theme alone
- A table grows with its longest word, so a long address makes the email wider than a phone. `table-fixed` on every table keeps it in
- The package comes with a command line tool and its dependencies. The bundle of the worker only gets the components and the renderer, about 2 MB

## Email services

- Resend answers 400 as well as 401 for a wrong key, and 403 for a domain that is not verified. The same `Idempotency-Key` with another body is a 409
- Nightmail answers 202 once an email is in its queue, so a later bounce is only visible in its own logs. The same `Idempotency-Key` with another body is a 409, and `Message-ID` can't be set
- Brevo remembers an `idempotencyKey` for only 15 minutes, and its documentation doesn't say what a repeated request gets. Our retries go on for hours, so we send none. An email that Brevo accepted without us getting the answer arrives twice
- Mailgun keeps US and EU domains at two addresses, and takes a form, not JSON
- Amazon SES has no API key for its HTTP API. Every request has to be signed, so use its SMTP address

## bun check, bun lint and bun fmt

The settings of `bun lint` and `bun fmt` are in `bunfig.toml`.

- `bun check` needs a `tsconfig.json` where it starts, and the root has none. The `check` script in `package.json` names the folders, and `bun check` runs that script by itself
- `bun lint` can't turn on all rules of a plugin at once. The category `correctness` brings the accessibility rules, and the rules from other categories are listed one by one
- `bun lint` has no rules for CSS. A mistake in `styles.css` only shows up in the build or on the page
- `@typescript-eslint/no-useless-default-assignment` is wrong when the function gets its type from another function whose parameter has a default value. `bun check` knows that the parameter is optional
- `import/default` doesn't find the default export of a CommonJS package, so it is off. `bun check` checks the same thing
- `bun fmt` would pad every table in Markdown and format the originals in `docs/sources`, so `.md` files are skipped

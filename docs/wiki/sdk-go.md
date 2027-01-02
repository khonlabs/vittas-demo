# The SDK for Go

`sdks/go` has what `packages/sdk` has for JavaScript, with the same attributes and the same rules. [Framework adapters](adapters.md) explains those, and this page has what is different in Go. How to use it is in its [README](../../sdks/go/README.md).

| Part | Job |
| --- | --- |
| `internal/core` | Starts OpenTelemetry, creates steps, records errors, reads loggers, measures the process, sends OTLP. `internal/clean` removes personal data, by [the list](../../sdks/cleaning.json) that the SDKs of all languages follow |
| `vittas` | What an app can call itself, and `vittassql` for `database/sql` |
| `internal/nethttp` | What adapters on top of `net/http` share: the writer, serving a request and running one step |
| `vittasgin`, `vittaschi`, `vittasmux`, `vittasecho`, `vittasfiber`, `vittashttp` | One adapter for each framework, and one for `net/http` alone |
| `vittaspgx`, `vittasredis`, `vittasgqlgen` | pgx, go-redis and gqlgen |

Each adapter is a module of its own, so an app with Gin does not download Fiber. Inside the repository `replace` points them at the code next to them, and packing removes that line.

## What Go does not allow

Go has no way to wrap a method while the app runs, and it does not tell who called what. That decides most of the SDK.

- **A service says itself that it wants to be measured**, with `defer vittas.Trace(&ctx, &err)()`. The name of the function comes from the stack. The pointers are there because the function goes on with another `ctx`, and because the error is only known when it returns
- **Code that passes no `ctx` on is matched by its goroutine.** `log.Println` and `db.Query` don't say which request they belong to. Go hands the labels of its profiler to every goroutine that another one starts, so each request gets empty labels whose address leads to it. They don't show in a profile. `runtime_getProfLabel` is read with `go:linkname`, which Go [promises to keep](https://go.dev/issue/67401). A version of Go that was not tested yet leaves this out, so it can never keep an app from being built. An app that sets labels itself keeps its own
- **An error has no stack.** It starts at the function that returned the error, or where the error was made when it says so, as those of `github.com/pkg/errors` do. Its type is the one of the root cause, because the errors around it only add words. A handler like `h.Create` is a function without a file, so `findMethod` looks for the real one among its neighbors
- **Nothing runs after a panic that nobody catches.** Go can write its last words to a second file, so every process keeps one, and the next one that starts sends what it finds, under the version of the process that crashed. A panic in a request of Fiber, `RunJob` or `Go` is sent right away and goes on through `core.PanicAgain`. That name in the file tells the next process to leave it out. A new container without the folder of the old one, as in Kubernetes, has nothing to send
- **A line at the level `fatal` is sent before its logger ends the process**, which it does as soon as the line is written. A line about a panic waits for nothing, because a request can catch that and would be held up. Nothing can run when the app calls `os.Exit` itself
- **A library keeps to itself what it was told.** What an app hides in its log with `ReplaceAttr` has to stay hidden here too, but `log/slog` shows nobody the options of its handlers, so the SDK reads that private field

## Sending

- **The exporters of OpenTelemetry write the data, and `outbox.go` sends it.** On their own they wait for the answer to each batch. Meanwhile their queue fills, and what has no room is dropped without a word. With 50 ms between the app and Vittas, 2,021 of 10,000 requests arrived. So the outbox stands in for the network: an exporter gets its answer at once, and the batch waits until Vittas has it, one after the other, with the rests and limits that [the SDK for JavaScript](adapters.md#sending) has
- **There are two limits.** The queue holds 8,192 steps or 32 MB until they are written, and as many again for requests and jobs, so that those are still counted right. OpenTelemetry only looks at the number, so `queue.go` weighs each item and has a batch written as soon as 2 MB wait. The outbox holds 16 MB of each kind, compressed. An app with a full outbox used 103 MB in all, and never waited
- **What is lost is said**, at most once a minute and when the app ends: `Lost 139264 steps, because ...`. An app that ends before Vittas has everything says how much is left: `5000 steps have not reached ... yet`. `queue.go` counts, because the queue of OpenTelemetry doesn't tell
- **A refusal is said once for each status**, such as 413 for a body that is too large. It is about one batch, and the next one can be fine, so an app would say it again after every success. Nothing says that sending works again after it, because it always did. Any other answer that stops all data is said when it starts and when it is over, once for all kinds of data
- **How much one app can send**: a core writes about 180,000 steps per second. On the way it is one batch of 2,048 for each round trip, so about 40,000 steps per second at 50 ms. Shorter peaks above that wait in the outbox. Measured by hand on a shared machine with 4 cores
- **Only an address of the same host is followed**, and only with 307 and 308. A proxy that wants people to sign in would get the key otherwise, and its page would look as if Vittas had taken the data
- **Nothing of the SDK waits for the terminal.** When nobody reads it any more, writing can wait for ever, so a message has 100 ms. It goes around `os.Stderr`, because Go ends a process whose terminal is gone
- A batch above 4 MB goes in halves, because Vittas takes 16 MB at a time. One with something that cannot be written does too, so only that is lost

## Frameworks

Middleware is two steps in all of them, before and after the functions behind it, as in [Hono](adapters.md#hono).

| Framework | How its functions get their steps |
| --- | --- |
| Gin | A `gin.Context` has the chain of its route in a private field. The adapter puts one that measures in its place, prepared once for each route. The field has been the same since the first version, and an app is left as it was when it is not there |
| chi | It joins middleware as soon as it gets it, so nothing can be found afterwards. `vittaschi.NewRouter()` is a `chi.Router` that measures each function on its way into the real one. A router of chi itself is one step. Chi finds a route one router at a time, so when a guard answers, `visit.go` asks the last router that the request got to for the rest of the pattern |
| Gorilla Mux | It joins middleware again for every request, from a list in a private field of each router. `vittasmux.Handler(r)` puts ones that measure in that list, and a last one that gets the handler of the route. Routers inside are found with `Walk`. The field has been the same since 1.6.1, and an app is left as it was when it is not there |
| Echo | It joins all functions again whenever the app adds one. The adapter waits for that moment, puts steps around the new ones and lets Echo start over. The binder and serializer of Echo and the error handler of the app are fields, and get their steps at the first request, because the app can set them after it made the app. Echo reads its logger at every request, so that field is only replaced while the app adds functions, and each request gets a logger that sends, made from the one that the app has at that moment. A middleware that panics when Echo calls it a second time stays without a step |
| Fiber | Its routes have a list of functions, which gets replaced right before the first request, when the routes of mounted apps are in place. The first function of the app starts the request and answers its error the way Fiber does. What the SDK knows about the request is in its `Locals`, so a restarted routing, a mounted app and an app that gets the request from another one all find it, and it is gone when the request goes back. After a timeout, only the function that took too long uses the context, so the SDK leaves it alone. Text of a request is only valid until it ends, so everything that is kept is copied. `vittas.Go` asks the adapter for a copy of the values, through `core.KeepValues`, because the `fiber.Ctx` soon belongs to another request |
| `net/http` | `vittashttp.Handler` goes around the app. A `http.ServeMux` can say what it will do with a request, so the adapter asks it first and puts the step around the whole mux. The mux and its handlers stay those of the app. Middleware needs `vittashttp.Chain` |

### Gin

- **The app sees nothing of the SDK in its own things.** `c.Keys` only has what the app put there, so the SDK looks for the request inside a `*gin.Context` through `gin.ContextRequestKey`. `core.LookInside` is how an adapter teaches the core such a context
- **Templates need `vittasgin.Views`.** An app may ask `r.HTMLRender` for its type, and that would panic when the SDK had put its own there. This follows [ADR 0051](decisions/0051-never-replace-what-the-app-can-compare.md)
- **`c.Error` does not end a function**, so an error belongs to the function that ran when it was added. The app can empty the list, so the adapter remembers the last error and not how many there were
- **An app inside another one** shows its own routes, such as `/shop/orders/:id` and not `/shop/*any`. `HTTPRequest.FoundRoute` puts what a `http.StripPrefix` took away back in front
- **A request that the app makes for itself is one of its own**, such as each part of a batch that a handler gives to `engine.ServeHTTP`. They run at the same time, so in one chain their steps got mixed up, and the batch had the route of the last one. The adapter knows them by three things: the context belongs to a request, this engine has seen that request in another `*gin.Context`, and the writer is not one of Gin. The last one is there because a handler can also move its own request to another route
- **After its time is up, a function no longer reads the `*gin.Context`.** Middleware such as `gin-contrib/timeout` runs the functions behind it on another goroutine and answers by itself, and reading then is a data race. The middleware finds their `c.Error` when it returns

### chi

The SDK for chi stands between the app and the `http.ResponseWriter`. Apps ask a writer what it can do, such as `http.Flusher`, and go by the answer. So `writer.go` in `internal/nethttp` can do what the one below can, no less and no more, and hands every call on as it is.

- **A request can leave the way that chi chose.** Middleware changes the path or the method, or gives the request a context of its own, so each step remembers what it got, and `visit.go` looks for the route from there
- **After a timeout, chi's own context is not read.** The functions behind `http.TimeoutHandler` still run and chi writes to it, so the route comes from what the steps remembered
- **A handler for batches sends requests through the same router.** Each one is a request of its own with its own route. One that chi brought here, as to a router that is mounted, carries chi's context and is still the same request
- **A router without routes has no middleware.** Chi answers with its page for unknown routes right away, so `NotFound` measures the request there

### Gorilla Mux

- **`Handler` goes around the whole router**, because mux calls no middleware for an unknown route, a wrong method or a redirect
- **The lists change twice at most**, in `Handler` and at the first request, for what the app added in between. When nothing was added, nothing is written, because another server can be using the same router already
- **The app finds its own things.** `GetHandler`, `Walk` and the page for unknown routes give what the app put there, so that page has no step. Only a middleware that asks for the type of `next` sees a function of the SDK
- **A route without a handler has to stay one.** Mux answers 404 when the handler is `nil`, and a step around `nil` would be a panic
- **Each step tells the request its route**, so the innermost router wins, also behind `http.StripPrefix`. That one can lead back to the same router, so what was taken away is worked out for each route and not once for the router
- **A request that a handler sends through the router is one of its own**, as in Gin and Echo. Only its writer tells it apart from a `http.StripPrefix` that leads back to the router, see `batch.go` in `internal/nethttp`. A writer that holds another one counts as the one of the caller, because showing two requests as one is better than counting one twice
- **A nil router as a handler** stops `Walk` with a panic, so the SDK doesn't look into it. Without the SDK such an app starts too

### Echo

- **A validator needs `vittasecho.Rules`, and templates need `vittasecho.Views`.** They are types of the app, and a handler may ask for them, as in `c.Echo().Validator.(*Validator)`. The reason is the same as for the templates of Gin
- **An app inside another one** shows its own routes, as in Gin
- **A handler for batches gives each part to the app with `ServeHTTP`**, and each part is a request of its own. The SDK knows them by three things: the context belongs to a request, this app has seen that request already, and the answer does not go into one of Echo. A handler that only moves its request to another route passes its own answer on, so that counts once

### net/http

- **The route is known as soon as the mux is asked**, so a guard that rejects a request asks it on the way out. Asking takes a second search in the mux, which is well under a microsecond
- **A request that a handler sends through the mux or the app is one of its own**, as in the other frameworks. The adapter sees it at the first thing of its own that the request passes, which can be a handler in `Chain`. A middleware that collects the answer in a writer of its own, such as a cache, goes on with what the caller asked for, so the method and the path tell the two apart
- **A function that a guard returned is not named after it.** In `mux.Handle("/a", RequireUser(create))` the name that Go knows is `RequireUser`, so the step has the name of the route. `CreateOrder(store)` keeps its name
- **A function that makes many handlers names none of them.** With `mux.Handle("GET /a", wrap(list))`, every step would be called `wrap`. As soon as a second pattern leads to the same name, both have the name of their route
- **The request that the app gets is a copy, and what is new in it goes back**, because without the SDK every function has the same one. Only fields that changed are written, or a goroutine that a middleware left behind would read the request while it is written. Nothing goes back while a function behind still runs, as after a timeout that the app made itself, because that function may write to its request
- A mux that nobody can see, behind middleware without `Chain`, still leaves its pattern in the request when no function made another copy. When it did, the route is lost, and the SDK says so once in the terminal

### All of them

- **When one of several functions fails, the ones that were canceled because of it are no failures.** What counts is that another failure of the request is not just `context canceled`. When nothing else failed, being canceled is what went wrong
- **A caller who leaves is no failure, whatever the status**, such as at the end of a stream of events. Neither is what the app could not write to them. Any other error still counts
- **The app gets the connection of the server itself after `Hijack`**, because libraries for WebSockets ask for its type, such as `*net.TCPConn`. So the SDK puts nothing around it and looks once a second whether it is closed, with one goroutine for all of them. It holds such a connection only weakly, because Go closes one that the app has forgotten, and would not do that while the SDK holds it. For a connection that it cannot look at, the request ends when the handler returns
- **A writer only says what the one below it can do.** `io.Copy` into an answer that [stays open](adapters.md#answers-that-stay-open) still goes through `ReadFrom` of the server. The SDK reads along to see when the first part leaves
- **What a function reports after its step has ended gets a step of its own**, such as behind a `http.TimeoutHandler` that gave up. By then the steps around it are sent
- A request gets a new context, so the app works with a copy of the `http.Request`. The server only deletes the uploaded files of the one it made, so `core.HandBack` gives it what the app has read. Without that, every large upload stays on the disk
- An answer can stop in the middle, as with `httputil.ReverseProxy` when the service behind it breaks off. The request keeps the status that was sent, such as 200, and counts as failed. It is no failure when the caller left
- Only the innermost function catches a panic and throws it again. Each time adds lines to the stack that the app prints
- A goroutine that a handler left behind starts work while the request moves on. So what a step goes under is asked once, and whoever asks for the id of a step makes sure that it is sent. A step under one that never comes holds the request back for a minute and marks it as slow
- **What a request or job leaves behind belongs to it when it starts within 5 seconds of its end**, or within 10 minutes inside of a step that is still going on. That is [the rule of every SDK](adapters.md#steps). A goroutine that polls keeps the context and the labels of the request that started it, and would be a part of it for as long as the app runs. `stepIn` in `context.go` decides this, the one place where everything asks where it belongs, by the rule in `entry.go`
- Middleware such as `otelgin` makes a server span of its own, and Vittas counts those as requests. `processor.go` turns one that starts inside a request into a part of it. In an app that sets up OpenTelemetry itself, that span goes where the app sends it, and not to Vittas
- **The mark that a trace is recorded goes on as it came in**, in `propagator.go`. Other services go by it, and Vittas gets every step either way
- A mistake in the SDK must leave the app with the context that it had. So a function that gives a context sets its result before `defer safely()`
- A value that could not be read is no failure when the app went on without it, such as `?page=x` in an app that then shows the first page

The name of a function decides its layer, as in Express. `Describe` in `function.go` turns what the compiler calls it into what people write, such as `orders.Handler.Get`. A function that another one returned has the name of the one that made it, such as `RequireRole` for `RequireRole("admin")`.

`http.TimeoutHandler` around a router answers 503 by itself and drops what the app writes later. So a request whose time was up counts as 503 when the writer below all others is the one of that handler.

## Databases

| Library | How it is measured |
| --- | --- |
| `database/sql`, with GORM, sqlx, Ent and others on top | `vittassql` stands between it and the driver. It answers for whatever a driver can't do in the way that `database/sql` would have, so nothing changes for the app |
| pgx 5 | Its own tracer interface |
| go-redis 9 | Its own hooks. What the server refuses while a connection opens is no failure, because go-redis asks for more than most servers know |

- A query is done when its rows were read, because many drivers read them while the app asks
- Nothing is measured outside a request or a job, such as migrations while the app starts
- How busy a pool is comes from its own statistics, every second

## What stays in memory

A job can run for days, so a request or job keeps only what is still open and its last 100 failures. Whether a failure counts is only known at the end, and an app that went on after a hundred others has dealt with the first ones. The SDK for Java has the same limit.

A connection can stay open for hours and pass the same middleware with every message, so a function that has returned is taken out of its request at once.

Another goroutine can be changing a value that the app logs, and Go ends the process when a map is read at that moment. So `printed.go` looks only at what the text handler of `log/slog` looks at too. A line with JSON is read from what the handler of the app has printed.

Reading its text is more than half of the work of measuring a query, so up to 1,000 of them are remembered, except those over 16 KB. Every other text is cut to twice its limit before the SDK looks for secrets in it. An error is compared with about 40 ways in which databases and libraries quote a value. Each has a few words that must be there, and looking for those first makes it 15 times as fast.

## Sending

- The core compresses what it sends, at the fastest level. The exporters only know the default one, which took most of the time of sending
- The SDK leaves signals to the app, because Go has no way to add to what an app does with them. `defer vittas.Flush()` in `main` sends the last second
- The default client of `net/http` is measured by itself. Another one gets `vittas.Transport(nil)`
- The SDK runs beside the OpenTelemetry of an app and shares nothing with it, whichever of the two starts first. Only when the place for traces is still free at the first request, the SDK takes it, so that libraries which use OpenTelemetry show up in Vittas. See [ADR 0057](decisions/0057-the-go-sdk-runs-beside-opentelemetry.md)

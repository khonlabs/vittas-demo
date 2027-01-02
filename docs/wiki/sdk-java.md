# The SDK for Java

`sdks/java` is a starter for Spring Boot 3.5 and 4. It has what `packages/sdk` and `packages/sdk-nestjs` have for NestJS, with the same attributes and the same rules. [Framework adapters](adapters.md) explains those, and this page has what is different in Java. How to use it is in its [README](../../sdks/java/README.md).

| Package in `internal` | Job |
| --- | --- |
| `core` | Creates steps, records errors, carries the trace on. Knows nothing about Spring |
| `clean`, `send` | Removes personal data, by [the list](../../sdks/cleaning.json) that the SDKs of all languages follow. Starts OpenTelemetry, finds the version, writes and sends OTLP |
| `spring` | Starts the SDK, names classes the way people know them, puts one object in the place of another |
| `web` | Filters, Spring Security, interceptors, arguments, controllers, exceptions, answers |
| `service` | The app's own beans, `@Async`, `@Scheduled`, events |
| `database`, `outgoing`, `messaging`, `graphql`, `socket` | One kind of library each |
| `logs`, `metrics` | Logback and Log4j, the process and its pools |

The class `Vittas` is all that an app may call. `tests` runs a shop with everything in it, on the oldest and the newest Spring Boot.

## How it works

Spring makes nearly everything in an app and says when. So the starter needs no Java agent, no change to bytecode and no code in the app.

- **A bean is measured the way `@Transactional` works**, with an advisor for the beans of the app's own packages. Spring makes a class at runtime that calls the SDK around each method. Final classes, private methods and calls of a bean to itself can't be measured for the same reason that `@Transactional` does nothing there
- **Filters are replaced after the last one was added.** They come from beans, annotations and code, and only Tomcat or Jetty knows all of them. Between the last one and the first request, each one is put into a `TracedFilter`. The bean stays what it is, so the app can still inject it
- **Spring Security** has a list of filters inside one filter of the server. It lets anyone decorate that list, and the adapter keeps a decorator that the app has
- **Most steps never become a span.** `StepContext` makes one when someone asks for its ID, because an app has far more short steps than long ones. See [the rule of 1 ms](adapters.md#databases)
- **A request starts before the first filter and ends after the page for an error**, in a listener of the server. `Aftermath` keeps the thread connected until then, because Tomcat writes about an exception after the last filter returned
- **Parts inside of Spring change once every bean is ready.** The app can still look at them and put its own in while it starts, and `AfterStartup` waits for that
- **What an exception means is known at the end.** `ErrorSteps` hears about it before the app makes an answer of it, and never answers by itself. Until then a request or job keeps only what is still open and its last 100 failures, [as in Go](sdk-go.md#what-stays-in-memory)
- **A WebSocket belongs to its request until it is closed.** The servers tell nobody about that once the connection is upgraded, so `OpenConnections` finds the request of a handler by `Sec-WebSocket-Key`, and `WatchedHandler` stands around the handlers that the app gave to Spring. Nobody tells it about `GraphQlWebSocketHandler`, `@ServerEndpoint` and SockJS, so their request ends when the connection is accepted
- **Work on another thread is wrapped**, so that it knows its request. A `PriorityBlockingQueue` compares the tasks of the app with each other and cannot compare a wrapper, so the SDK leaves such threads alone
- **What a request or job leaves behind belongs to it when it starts within 5 seconds of its end**, or within 10 minutes inside of a step that is still going on. That is [the rule of every SDK](adapters.md#steps). A thread that polls keeps the place of the request that started it, and would be a part of it for as long as the app runs. `StepContext.stepIn` decides this, the one place where everything asks where it belongs, by the rule in `Entry`
- **A text that repeats input is cleaned by its shape.** `Message` knows how Java, Spring, Jackson and each driver write about a value that they refused. It also cleans lines at the level of an error and those of libraries, because Hibernate, Tomcat and Spring write the same texts to the log. Texts of the app itself are sent as they are
- **The SDK records every trace, and does not ask others to.** `Propagation` passes on the decision of the app's own OpenTelemetry, then the flag of the caller, and says that the trace is recorded only when it starts here
- **A line of the log is cut before it waits to be sent**, because thousands of long ones would fill the memory while the receiver is gone. The search for secrets in it runs on the thread that sends
- **A refusal is said once for each status**, such as 413 for a body that is too large. It is about one batch, and the next one can be fine, so an app would say it again after every success. Nothing says that sending works again after it, because it always did. The same goes for [Go](sdk-go.md#sending)

- **Sending never holds up the app.** A thread of the app puts what it measured into a queue without a lock. `Batches` packs it on another thread, and `Outbox` keeps each batch until Vittas has confirmed it. A full queue drops steps before it drops requests
- **What counts is how long the data is, and not only how much.** `Weight` says about how many letters an item has. At most 8,192 items or 32 million letters wait for the thread that packs, and a batch closes at 2,048 items or 2 million letters. One that still has more than 4 MB goes in halves. Without that, one request with 2,500 long lines made a body of 16.9 MB, which Vittas refuses

Without an API key no bean of the SDK exists, so tests of the app run as if the starter were not there.

## What must not change

An app must not be able to tell whether it has the SDK. `SameAnswersTest` starts apps with and without it and compares every answer. One of them, `attic`, does what few apps do, and most parts of it broke once.

- **A bean gets a class in its place only when nobody can notice.** Such a class has empty fields, so every way around its public methods finds nothing in them. `Proxies.isReplaceable` leaves a class alone when it has
  - a private method that Spring calls, such as one with `@Scheduled` or `@EventListener`
  - a public field, a public `final` method, or a method that only another package can replace
  - a `suspend` function of Kotlin, which Spring runs with Reactor behind a proxy
  - a hidden field or method that some code uses on an object that is not its own `this`. No signature tells that, so `Insiders` reads the bytecode of the nested classes, and of the package when a member is not private. It says yes when it is not sure. The SDK fills the fields that Spring filled, so those don't count
- **A service that the app may tell apart is left alone too.** `AppBeans` does that for one with `equals` or annotations of the app, for one of several with the same interface, for a generic interface, and for what is written down, such as a bean of a session or one that a controller returns
- **A pool of HikariCP keeps its private field `pool`**, because Spring Boot reads the metrics of the pool from it
- **What a bean is declared as decides what can stand in for it.** `BeanReplacer` checks that, and gives two beans that need each other the same object
- **A pool stays a `ThreadPoolExecutor`**, because apps cast it to ask how busy it is. `TracedPool` passes every method on
- **What the app put into Spring keeps its class** wherever the app can get it back, such as handlers of return values, request factories and decorators of tasks
- **The SDK never writes into a final field.** Java 26 warns about it, and a later one will refuse. So a class with one that others can read is left alone

## Databases

| Library | How it is measured |
| --- | --- |
| Everything over JDBC, such as JPA, jOOQ and MyBatis | The connections of a `DataSource` are stood in for, down to each statement. Java makes a class with every method of the interface, so a new version of Java or of a driver changes nothing |
| Spring Data, for any database | The repositories are a step, because their methods are what the developer knows |
| Redis with Lettuce | Its own listener for commands |

## Apps with their own OpenTelemetry

Many Java apps have the agent, the starter of OpenTelemetry or Micrometer Tracing. The SDK runs beside them and shares nothing, see [ADR 0053](decisions/0053-the-java-sdk-runs-beside-opentelemetry.md). `Tracing.isOffered` says whether the SDK also is what the API of OpenTelemetry finds in this app. Only then do its steps show up as the current span.

- **A scope of the SDK never stays open past the code that opened it.** What follows an exception up to the page for the error is held in `Aftermath`, a `ThreadLocal` of the SDK, and not in the context of OpenTelemetry. The agent closes its own scope in between, and one that is closed out of order stays on the thread for the next requests
- **The parent of a span is given as its ID only.** The agent drops a span whose parent is an object that it did not make
- **`Outbox` sends below a span that nobody records**, so the agent does not show the requests of the SDK among those of the app

`ProcessTest` runs an app with the agent and looks at what both of them send.

## What is not measured, and why

- **Requests to Spring WebFlux.** A reactive chain runs in pieces, each on any thread, and Reactor has a hook for all of them together but none that says which piece belongs to which function of the app. Guessing would put steps in the wrong place. The SDK says so when such an app starts. Logs, metrics and background work are sent
- **A native image.** It has no classes made at runtime, which all of the above needs
- **A `WebClient` that asks again inside the same reactive chain** gets a step for the first request only, because the second one runs on a thread that knows nothing about the caller
- **Thread pools of a class of their own**, such as `ScheduledThreadPoolExecutor`. The work runs, but is not connected to its request
- **An exception in `submit` or a `CompletableFuture` that nobody asks for.** Java keeps it in the future and tells nobody, and looking into every future would also find those that the app deals with later. What ends a thread, as with `execute`, is seen
- **What nobody catches, after the app has set its own `Thread.setDefaultUncaughtExceptionHandler`** once Spring Boot has started. Java has one place for that, and the last one wins. A thread with a handler of its own asks only that one
- The rest is in the [README](../../sdks/java/README.md#what-it-does-not-measure)

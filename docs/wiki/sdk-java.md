# The SDK for Java

`sdks/java` is a starter for Spring Boot 3.5 and 4. It has what `packages/sdk` and `packages/sdk-nestjs` have for NestJS, with the same attributes and the same rules. [Framework adapters](adapters.md) explains those, and this page has what is different in Java. How to use it is in its [README](../../sdks/java/README.md).

| Package in `internal` | Job |
| --- | --- |
| `core` | Creates steps, records errors, carries the trace on. Knows nothing about Spring |
| `clean`, `send` | Removes personal data, by [the list](../../sdks/cleaning.json) that the SDKs of all languages follow. Starts OpenTelemetry, finds the version, sends OTLP |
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
- **What an exception means is known at the end.** `ErrorSteps` hears about it before the app makes an answer of it, and never answers by itself. Until then a request or job keeps only what is still open and its last 100 failures, [as in Go](sdk-go.md#what-stays-in-memory)
- **Work on another thread is wrapped**, so that it knows its request. A `PriorityBlockingQueue` compares the tasks of the app with each other and cannot compare a wrapper, so the SDK leaves such threads alone
- **A line of the log is cut before it waits to be sent**, because thousands of long ones would fill the memory while the receiver is gone. The search for secrets in it runs on the thread that sends

Without an API key no bean of the SDK exists, so tests of the app run as if the starter were not there.

## Databases

| Library | How it is measured |
| --- | --- |
| Everything over JDBC, such as JPA, jOOQ and MyBatis | The connections of a `DataSource` are stood in for, down to each statement. Java makes a class with every method of the interface, so a new version of Java or of a driver changes nothing |
| Spring Data, for any database | The repositories are a step, because their methods are what the developer knows |
| Redis with Lettuce | Its own listener for commands |

## Apps with their own OpenTelemetry

Many Java apps have the agent, the starter of OpenTelemetry or Micrometer Tracing. The SDK sees that once every bean is ready. It then sends nothing itself and gives its steps to what the app has. The app has to send to Vittas and keep every trace, which the [README](../../sdks/java/README.md#with-opentelemetry-or-micrometer-tracing) explains.

## What is not measured, and why

- **Requests to Spring WebFlux.** A reactive chain runs in pieces, each on any thread, and Reactor has a hook for all of them together but none that says which piece belongs to which function of the app. Guessing would put steps in the wrong place. The SDK says so when such an app starts. Logs, metrics and background work are sent
- **A native image.** It has no classes made at runtime, which all of the above needs
- The rest is in the [README](../../sdks/java/README.md#what-it-does-not-measure)

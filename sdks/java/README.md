# Vittas for Spring Boot

Sends every step of a [Spring Boot](https://spring.io/projects/spring-boot) 3.5 or 4 app to Vittas: filters, security, interceptors, reading and checking the body, controllers, services, repositories, database queries and outgoing requests. Also sends its logs and metrics. Needs Java 17 or later. Works with Tomcat and Jetty, and with virtual threads.

Add the starter, and your code stays as it is. The SDK reads the address and API key from the variables of the Connect page, or from the `.env` in the folder where your app runs. When something is missing, it says so once in your log, and your app runs as usual.

## Install

Your Vittas server is the repository. With Maven:

```xml
<repositories>
  <repository>
    <id>vittas</id>
    <url>http://localhost:4318/sdk/maven</url>
  </repository>
</repositories>

<dependency>
  <groupId>io.github.khonlabs</groupId>
  <artifactId>vittas-spring-boot-starter</artifactId>
  <version>0.14.0</version>
</dependency>
```

With Gradle, in Kotlin or in Groovy:

```kotlin
repositories {
    mavenCentral()
    maven {
        url = uri("http://localhost:4318/sdk/maven")
        setAllowInsecureProtocol(true) // only for an address without HTTPS
    }
}

dependencies {
    implementation("io.github.khonlabs:vittas-spring-boot-starter:0.14.0")
}
```

Maven refuses an address without HTTPS, except `localhost`. To use one anyway, such as `host.docker.internal` while you build an image, allow it in `~/.m2/settings.xml`:

```xml
<settings>
  <mirrors>
    <mirror>
      <id>vittas</id>
      <mirrorOf>vittas</mirrorOf>
      <url>http://host.docker.internal:4318/sdk/maven</url>
      <blocked>false</blocked>
    </mirror>
  </mirrors>
</settings>
```

The Connect page fills in the right address.

## Settings

The variables of the Connect page are enough. Everything can also be a property of your app:

| Property | In place of | What it does |
| --- | --- | --- |
| `vittas.endpoint` | `OTEL_EXPORTER_OTLP_ENDPOINT` | The address of the receiver |
| `vittas.api-key` | `OTEL_EXPORTER_OTLP_HEADERS` | The key of the project |
| `vittas.service` | `OTEL_SERVICE_NAME` | The name of the service. Without both, it is `spring.application.name` |
| `vittas.version` | `OTEL_RESOURCE_ATTRIBUTES` | See [the version of your app](#the-version-of-your-app) |
| `vittas.environment` | `OTEL_RESOURCE_ATTRIBUTES` | Without both, it is a profile such as `production` or `staging` |
| `vittas.logs=false` | `OTEL_LOGS_EXPORTER=none` | Sends no logs |
| `vittas.metrics=false` | `OTEL_METRICS_EXPORTER=none` | Sends no metrics |
| `vittas.layers.<Name>=guard` | | Says what a filter or an interceptor is, see below |
| `vittas.services.enabled=false` | | Leaves your services alone |
| | `OTEL_SDK_DISABLED=true` | Turns everything off |

A name such as `RequireUserFilter` or `TenantCheckInterceptor` says that it is a guard. When the guess is wrong, say it yourself with `vittas.layers.TenantFilter=guard`. The layers are `middleware`, `guard`, `pipe`, `handler` and `provider`.

In tests with `@SpringBootTest` the SDK stays off, unless the test sets a key itself.

## More than HTTP

| What | What you see |
| --- | --- |
| Spring for GraphQL | Every operation is its own route, such as `QUERY Feed`, with a step for each resolver |
| WebSocket and STOMP | A trace for every message |
| `@KafkaListener`, `@RabbitListener` | A trace for every message. It continues the trace of the request that sent it |
| `@Scheduled` | A trace for every run |
| `@Async`, `@EventListener` | A step in the request that started it, also after the answer was sent |
| `@HttpExchange`, `RestClient`, `RestTemplate`, `WebClient` | A step for every request. The other service continues the trace |

Every request and message that your app sends says in its `traceparent` whether the trace is recorded. That is what the OpenTelemetry of your app decided for it, or else what the caller said. Vittas always gets the whole trace.

A message that waited longer than a minute gets its own trace. The time and errors of a job count for the job alone, not for the request that sent it.

When `@Valid` rejects a request, the step says which fields were wrong and which rules they broke, such as `items[].amount: Min`. What the caller sent never leaves the app.

## What the starter cannot find by itself

It measures what Spring makes. For the rest there is the class `Vittas`:

```java
import io.github.khonlabs.vittas.Vittas;

// Code that is not a method of a bean, or one that a bean calls on itself
Invoice invoice = Vittas.trace("render the invoice", () -> renderer.render(order));

// A client that is not a bean
HttpClient client = Vittas.trace(HttpClient.newHttpClient());

// A thread or an executor that Spring does not manage
pool.submit(Vittas.wrap(() -> sendReceipt(order)));

// A schedule or a queue that Spring does not know
Vittas.job("nightly report", this::sendReport);

// An exception that your code catches and answers by itself
catch (PaymentException e) {
  Vittas.recordError(e);
  return ResponseEntity.status(502).body("Try again later");
}
```

A job from such a queue continues the trace of the request that sent it when the message carries `Vittas.headers()`, and `Vittas.job(name, headers, task)` gets them back.

## Logs

What your app writes with SLF4J, Logback, Log4j or `java.util.logging` shows up in Vittas, at the step of the request that wrote it. Your terminal and your files look the same as before. Lines that your settings leave out are not sent either. `System.out` is no log.

## Metrics

The memory, heap, threads, processor use and garbage collection of your app are sent every 30 seconds, and how busy the connections of each HikariCP pool are. Add your own numbers to them:

```java
private static final Counter CREATED =
    Vittas.counter("orders.created", "{order}", "Orders that were paid");
private static final Histogram DURATION =
    Vittas.histogram("email.duration", "ms", "Until the mail server took it");

Vittas.gauge("queue.length", queue::size);

CREATED.add(1, Map.of("plan", "pro"));
DURATION.record(84);
```

What you send with a number, such as `plan`, splits it into one line for each value. Use only what has a few possible values, never the ID of a user or an order.

## The version of your app

Vittas compares requests before and after each deploy, so it has to know when the code is new. The SDK finds out by itself: the version is the commit that Coolify, Railway, Render or Heroku deployed, or the one in `git.properties`, which the [plugins that Spring Boot recommends](https://docs.spring.io/spring-boot/how-to/build.html) write into your app. Without a commit it is an ID made from your classes and libraries, such as `build a1b2c3d`.

This works in a container or with a profile named `production` or `prod`, so what you change on your own machine is not a deploy. There, the version is the one in your build file. To name a version yourself, set `OTEL_RESOURCE_ATTRIBUTES=service.version=...` with every deploy.

## Databases it sees by itself

Everything that goes through a `DataSource`, so also JPA, Hibernate, jOOQ and MyBatis. Redis with Lettuce, the client that Spring Boot uses. Time in other databases shows up in the service or repository that calls them.

## When your app crashes

An exception that nothing catches is sent, with the last logs and steps, and so is one that keeps the app from starting. Your app ends the way it does without the SDK.

## With OpenTelemetry or Micrometer Tracing

An app that already sends traces with the Java agent or the starter of OpenTelemetry, or with Micrometer Tracing, keeps its setup and everything it sends. This SDK runs beside it, and Vittas gets complete traces of its own. Both measure, so such an app pays for both. When you want only one, remove the other.

- Set `vittas.endpoint` and `vittas.api-key` in such an app. The variables that start with `OTEL_` are for all of OpenTelemetry, so your own setup would send to Vittas as well, and you would see everything twice
- A request to another service continues the trace of your own setup, which wrote its `traceparent` first. In Vittas, the other service then has a trace of its own

An app without OpenTelemetry can use its API, such as `GlobalOpenTelemetry.getTracer("shop")`, once it has started. Those spans show up in Vittas inside the step that made them. Ask for the tracer where you use it and not in a static field: whoever asks before the app has started gets one that does nothing, from OpenTelemetry itself.

## What it does not measure

- **Requests to Spring WebFlux.** Their steps run in pieces on many threads, so nothing outside the app can tell safely which step is inside which. The SDK says so when the app starts. Logs, metrics and background work are sent
- Classes and methods that are `final`, and methods that a bean calls on itself. Spring cannot get in between either, as with `@Transactional`
- Services that your app could tell from an object in their place. They work as always, and `Vittas.trace` measures a piece of their work. Those are services
  - with an `equals` of their own, or with an annotation of your app on the class or on a method
  - with a private method that Spring calls, such as one with `@Scheduled`
  - with fields or private methods that other code uses, such as a nested class that changes them
  - that are one of several with the same interface of your app, or have an interface with a type, such as `Handler<OrderPlaced>`. Apps often look those up by their class
  - that are made more than once, are `Serializable`, or are the answer of a controller
  - in Kotlin with a `suspend` function
- What a `suspend` function in Kotlin does after it waited for the first time. It goes on in another thread, which does not know the request
- Work in thread pools of a class of their own, such as `ScheduledThreadPoolExecutor`. It runs as always, but does not show up in its request. Use `Vittas.wrap`
- What a method that gives a `Mono` or `Flux` does after it returned
- Clients that your code makes itself, such as `RestClient.create()` and `new RestTemplate()`. Use the builder that Spring Boot gives you. Feign is not measured
- Jedis, Redis listeners, MongoDB, Kafka Streams, gRPC and the AMQP 1.0 client of Spring Boot 4.2
- Work on threads that take the most important task first, with a `PriorityBlockingQueue`. It compares the tasks of your app with each other, so nothing can be put around them
- Requests to Actuator on a port of its own
- What a `@MessageExceptionHandler` makes of an exception. The message counts as failed, also when the handler answered it. A STOMP message whose body cannot be read has no trace
- The time to read further rows of a large result after the query answered
- Everything after the first result of a GraphQL subscription
- How long a WebSocket of GraphQL, of SockJS or of `@ServerEndpoint` stays open. Its request ends when the connection is accepted
- A native image. It is not supported

## When Vittas does not answer

Your app does not notice. What it measured waits in memory, up to 16 MB each of traces, logs and metrics, and is sent when Vittas is back. The SDK says once in your terminal that it waits, and once that it goes on. When your app ends, it takes at most two seconds to send the rest.

## Data it never collects

Bodies, headers, query strings, values in SQL and Redis keys never leave the app, unless your app writes them to its log. Databases repeat values in their errors, such as an email that is already taken. Those become `?`.

Java, Spring, Jackson and the drivers of databases also repeat what the caller sent, as in `For input string: "ada"`. That becomes `?` as well, and the fields and rules take the place of a message about a request that was refused. What your own code writes into the message of an exception is sent, so leave a name out of it.

A line of the log that your app writes is sent the way it is. Lines at the level of an error and those of Spring, Tomcat, Hibernate and other libraries are cleaned like the message of an exception, because they often have one in them. Values that are named like a password, token, cookie or key are replaced with `[Redacted]`, but the SDK cannot recognize other private data. An email address in an error, or in a line at level `error` and above, is always a `?`, also one that you wrote yourself, such as `Contact ?`, because the SDK cannot tell it from one of a customer. What a pattern or a layout of Logback or Log4j hides does not count here, because the SDK reads a line before they do.

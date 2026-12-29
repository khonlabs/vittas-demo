# 0055 The SDK for .NET listens to .NET and sends by itself, and its core is proven

Status: accepted (2026-12-29). Extends [ADR 0036](0036-receiver-is-the-registry-for-go-and-java.md) to .NET, and follows [ADR 0050](0050-run-beside-the-opentelemetry-of-the-app.md)

## Context

This is the first SDK for .NET. The others had the same mistakes one after another: they shared the OpenTelemetry of the app and changed what it sent, they put something in place of objects that the app compared, and they lost data while Vittas restarted. The project owner asked to know all of those, to put correctness before speed, and for a formal proof that it works. Nobody but us tests it.

.NET already has what other languages need OpenTelemetry for. `Activity`, `Meter` and `DiagnosticListener` are part of the runtime, and nearly every library uses them.

## Decision

- **The SDK has no dependencies.** It listens with what .NET has, and writes OTLP itself. An app can't get a conflict of versions from it, and its own OpenTelemetry stays as it is.
- **It never puts anything in place of a service by itself.** `TraceWithVittas<IService>()` is one line, and the app decides.
- **What threads share is small and has a model in TLA+.** The models are checked in CI, and a test compares the code with them, transition by transition.
- **Only .NET 10 and later**, the oldest version with long support that new apps start with.
- **The receiver is a NuGet source** at `/sdk/nuget`. The files are plain, but the list of what a source offers needs absolute addresses, so the receiver writes that one for each request. `nuget.config` says that only our package comes from there, and that it comes from nowhere else.

## Consequences

- What OpenTelemetry changes in OTLP we have to follow by hand, as with PHP, Java and Python.
- A change of `Step`, `Lane` or `Pipeline` needs a change of its model. That is slower, and it is the point.
- The proof is about the order of events in the core. It says nothing about ASP.NET Core or a library, so those still need tests with each new version.
- Services show up only after one more line. Without it their time is in the handler.
- `dotnet add package` needs a file next to the project first, because NuGet has no address for a single package.

## Alternatives not chosen

- **The SDK of OpenTelemetry for .NET.** An app has one tracer provider for each source that it listens to, but samplers, processors and `Activity.Current` are shared, so either of the two would change the other.
- **The profiler of .NET**, which OpenTelemetry uses to rewrite code while the app runs. It sees every method, but needs native files for each platform and variables that must be set before the app starts.
- **Interceptors or a source generator** for services. They change how the app is built, and don't see calls in libraries.
- **nuget.org.** It needs an account, and a version there can't fit the receiver of each user. It stays possible later under the same name.

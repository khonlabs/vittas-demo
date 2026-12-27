# 0037 The SDK for PHP sends by itself, without OpenTelemetry

Status: accepted (2026-12-27). Extends [ADR 0036](0036-receiver-is-the-registry-for-go-and-java.md) to PHP

## Context

The other SDKs use the SDK of OpenTelemetry for their language, which starts once and then stays in memory. PHP is different: it starts the app again for every request, and forgets everything after it. So whatever an SDK needs to start is paid by every single request.

We measured the SDK of OpenTelemetry for PHP on a page that does nothing else, with PHP-FPM 8.3 and OPcache. Starting it and sending 10 spans took 6.3 ms of CPU for each request, loaded 322 files, and made the answer 3.2 ms later. It also brings two plugins for Composer, which has to ask before it runs any, so an installation in a script needs one more setting.

PHP also has no way to put something around a method while the app runs. The extension `opentelemetry` adds exactly that. It is independent of the SDK with the same name.

## Decision

- **The SDK writes OTLP itself**, as compressed JSON, and sends it with curl. What the receiver gets looks the same as from every other SDK. The package needs nothing apart from Laravel and two extensions that Laravel apps have anyway.
- **It sends after the caller has the answer**, once for each request, with everything in it. PHP-FPM can finish an answer and go on working.
- **It follows Laravel through what Laravel offers**: events, `extend` for the few objects that say nothing, and middleware lists that are replaced for one request. No file is generated, and no class of the app is changed.
- **Services are measured with the extension when it is there.** Without it, the app names the work with `Vitthas::trace()`.
- **The receiver is a Composer repository** at `/sdk/composer`: a list of the versions and one zip for each. As with Go and Java, these are plain files that `scripts/pack-sdk` makes, with the same `SDK_VERSION`.

## Consequences

- The SDK adds about 0.8 ms of CPU to a request that does nothing, all of it together, and the answer comes about 0.4 ms later.
- An app with its own OpenTelemetry can't share it with the SDK, as in the other languages. Its data would have to pass through two different systems in every request. Such an app sends to Vitthas with standard OpenTelemetry, or uses this SDK instead.
- What OpenTelemetry changes in OTLP we have to follow by hand. OTLP is stable, and the parts that the SDK writes are few.
- Composer refuses an address without HTTPS, also for `localhost`. The Connect page has the line that allows it only for such an address. It changes the settings of that one app.
- Services are the one part that needs a step on the server, or a line of code.

## Alternatives not chosen

- **The SDK of OpenTelemetry for PHP**, for the time that every request would lose.
- **Classes that stand in for the services**, which the container of Laravel would hand out. They break `final` classes, calls of a class to itself and every check for the exact class, so an app could answer differently.
- **An own extension or a program next to PHP** that collects the data. Both are more to install for a small team, and most hosts for PHP allow neither.
- **Packagist.** It needs an account and a repository of its own for the package, and a version there can't fit the receiver of each user. It stays possible later, because the name `vitthas/laravel` would be the same.

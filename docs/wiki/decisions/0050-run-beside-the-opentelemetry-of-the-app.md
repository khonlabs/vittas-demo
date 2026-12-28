# 0050 The SDK for JavaScript runs beside the OpenTelemetry of the app

Status: accepted (2026-12-28). Changes what [ADR 0047](0047-send-what-is-not-confirmed-at-the-end.md) says about certificates and headers at the end of a process: the second thread uses them now.

## Context

OpenTelemetry has one place in a process where everyone finds out how to send. The SDK took that place when it was free. When an app had taken it already, which Sentry does too, the SDK only added its steps to the traces of the app and sent them where the app sent. That went wrong in several ways:

- Vittas got nothing, or steps without a request, because the app's own sampling, exporter and address decided.
- The app's own data changed. It got spans that it never asked for, and its bill grew with them.
- When the app set itself up after the SDK, OpenTelemetry printed an error, and the app lost its data.
- The instrumentations of OpenTelemetry for HTTP, undici and `pg` replace functions of Node.js and of the driver. With an app that has them as well, everything was wrapped twice. They only work when they load first, and they made spans and metrics that nobody reads.

## Decision

- **The SDK keeps everything to itself**: its tracer, meter, loggers, propagator and context. It never asks the global ones of OpenTelemetry what is running.
- **It offers itself to libraries** that use OpenTelemetry, by filling the places that are still free when the app is made. `offer.ts` never replaces what is there.
- **It watches HTTP and `pg` by itself.** Node.js and Bun announce outgoing requests on a `diagnostics_channel`. A server says with an event that a request came in, so one method of `Server` is wrapped. For `pg` it is `query` of the client and `connect` of the pool.
- **When both send a `traceparent`, the one of the app wins**, because the app decided to have it.

## Consequences

- An app with its own OpenTelemetry or Sentry sends what it always did, and Vittas gets complete traces beside it. The two have different trace IDs.
- Both measure, so such an app pays for both.
- Spans that the app makes with its own OpenTelemetry are not in Vittas. An app without one can use the API of OpenTelemetry, and its spans go to Vittas.
- `http.server.request.duration`, `http.client.request.duration` and `db.client.operation.duration` are no longer sent. The times are in the traces.
- A new version of `pg` can change what we wrap. The tests run with the real driver.
- Servers with HTTP/2 have no request, as before.

## Alternatives not chosen

- **Add a processor to the app's OpenTelemetry.** OpenTelemetry has no way to add one later any more, and sampling would still decide what arrives.
- **Keep the instrumentations with a tracer of ours.** They would still wrap everything a second time and still have to load first.

# 0057 The SDK for Go runs beside the OpenTelemetry of the app

Status: accepted (2026-12-29). Does for Go what [ADR 0050](0050-run-beside-the-opentelemetry-of-the-app.md) decided for JavaScript.

## Context

- An app with its own OpenTelemetry got our steps in its own traces, and Vittas got nothing. The app's sampling, address and bill decided.
- When the app set itself up after the SDK, its spans went under steps that it had never heard of.
- A tracer that a package keeps in a variable belongs for ever to the first setup in the process. The SDK was often first, because `Handler` comes early, so the app lost those spans.

## Decision

- **The SDK has a tracer, loggers and a meter of its own**, and never asks OpenTelemetry which ones the app has.
- **It offers itself for all three when the first request or job comes**, if the place for traces is still free. By then an app has set itself up. `offer.go` never replaces what is there.
- **A context shows our step as the current span only while libraries send to Vittas.** In an app with its own setup, `trace.SpanFromContext` finds the span of the app, as without the SDK. Our steps find each other by a key of their own.
- **When both have a `traceparent` for an outgoing request, the one of the app wins.** One that a proxy passes on from its caller doesn't count as that.

## Consequences

- An app with its own OpenTelemetry sends what it always did, except for the parent in the next point, and Vittas gets complete traces beside it. The two have different trace IDs, unless a caller sent one, and such an app pays for both.
- A request that only the SDK measures carries our `traceparent`, because Vittas could not join two services otherwise. When the next service has its own OpenTelemetry, its span there goes under one that only Vittas knows. The mark that a trace is recorded is the one of the app's own span, so a sampler that follows its parent decides there as the app did here. Measuring that client with the setup of the app as well avoids this.
- Spans that the app makes with its own OpenTelemetry are not in Vittas.
- Without a setup of its own, spans from before the first request go nowhere, such as those of a migration at the start.
- An app that uses a provider without giving it to `otel.SetTracerProvider` looks as if it had none, so its spans can go under our steps.
- `internal/beside` compares what an app records with and without the SDK, whichever of the two comes first.

## Alternatives not chosen

- **Add a processor to the provider of the app.** Only the one of the official SDK takes one later, and sampling would still decide what arrives.
- **Never offer the SDK.** Most apps have no setup of their own, and would lose what their libraries can measure, such as `otelgrpc`.

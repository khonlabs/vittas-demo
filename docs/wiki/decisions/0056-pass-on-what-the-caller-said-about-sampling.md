# 0056 The SDKs pass on what the caller said about sampling

Status: accepted (2026-12-29). Holds for the SDK of every language.

## Context

A `traceparent` ends with a flag that says whether whoever sent it keeps the trace: `01` for yes and `00` for no. The receiver of Vittas decides which traces to keep, so the SDKs record every request whatever the flag says. They also sent `01` with every call to another service.

Many services with an OpenTelemetry of their own go by that flag. One that keeps 1% of its traces kept 1 of 100 calls from an app, and all 100 after the app got our SDK. An app that was told `00` told the next service `01`. And an app whose own OpenTelemetry kept nothing still sent `01` through a client that only our SDK watches. Installing an SDK must not change what other services do, or what they pay for.

## Decision

What an app tells the services and queues that it calls is the first of these that there is:

1. **What the app's own OpenTelemetry decided** for the request that is running
2. **The flag that came in** with the request
3. **`01`**, because the trace starts here

This is only about a `traceparent` that the SDK writes. One from the app's own OpenTelemetry stays as it is.

- **The SDK still records everything.** The flag never decides what goes to Vittas, so two services with Vittas stay linked, with all their steps, also with `00`.

In JavaScript this is a sampler that answers "record" in place of "record and sample". OpenTelemetry then puts the flag on every span and in every header by itself. When a header is written, `propagation.ts` asks the global OpenTelemetry of the app for its running span.

## Consequences

- A caller's decision reaches every service behind the app, as it does without us.
- **A service that goes by its caller still keeps every call from a request that came without a `traceparent`**, when the app has no OpenTelemetry of its own. Its owner can sample by itself instead, with `traceidratio` in place of `parentbased_traceidratio`.
- A service with plain OpenTelemetry that sends to Vittas can leave out a trace that has `00`. It did that before the app had our SDK too.

## Alternatives not chosen

- **Always send `01`**, as before. It changes the data and the bill of other teams.
- **Send `00` when the trace starts here.** A service that goes by its caller would then keep none of those calls.
- **Send no `traceparent` when the trace starts here, and link through a header of our own.** Services with plain OpenTelemetry would no longer be linked, and they are a way to use Vittas.

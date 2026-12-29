# 0053 The SDK for Python runs beside the app and sends by itself

Status: accepted (2026-12-29). Does for Python what [ADR 0050](0050-run-beside-the-opentelemetry-of-the-app.md) and [ADR 0051](0051-never-replace-what-the-app-can-compare.md) decided for JavaScript.

## Context

- An app with its own OpenTelemetry got our steps in its own traces, and Vittas got nothing.
- The exporters and batches of OpenTelemetry try a batch again for a few seconds and then drop it. An update of Vittas takes longer than that. A copy of the process counted metrics twice, a number of the app that hung kept the traces waiting, and a signal in the wrong moment could stop the app from ending.
- Some apps behaved differently with the SDK. A service with a method that calls itself hit the recursion limit, one that kept its methods in a list no longer found them, and middleware that looks at what is behind it did not see it.

## Decision

- **The SDK has a tracer and a meter of its own.** It offers itself as the place for the traces of libraries when the first request comes and that place is still free. It never takes the one for metrics or logs, and never replaces what is there.
- **`_send` keeps each batch until Vittas has accepted it**, as the same bytes, so Vittas knows a batch that it already has. One thread sends everything, and a second one reads the metrics. Up to 16 MB wait for each kind of data, compressed. Then new data is dropped, and the app hears about it once.
- **What we are not sure about is left alone.** A method of a service gets no step when something besides its class holds on to it, or when it calls itself. If FastAPI has changed so much that the middleware can't be put together with our steps, the app runs with its own.
- **A test compares every answer of an app with and without the SDK.** `fastapi_corners.py` has the habits that were broken once. A case that was wrong belongs in there.

## Consequences

- An app with its own OpenTelemetry sends what it always did, and pays for both. Spans that it makes itself are not in Vittas.
- A process ends at most two seconds later than without the SDK, as before, also when Vittas is away. What was waiting is lost then.
- A method without a step counts in the step around it. `@trace` still adds one, because then the app asked for it.
- The SDK has its own code for sending, about 500 lines. The bytes are compared with those of OpenTelemetry in tests.
- `type(middleware)` shows our class where `isinstance` shows the one of the app.

## Alternatives not chosen

- **`sys.monitoring`**, which tells about calls without replacing any function. It needs Python 3.12, and does not say which call an `await` goes on with.
- **A processor in the app's `TracerProvider`.** Its sampling would decide what arrives, and what it adds to a span would be sent to Vittas.
- **Keeping the batches of OpenTelemetry with other settings.** It has none for keeping a batch until it was accepted, and none for a copy of the process.

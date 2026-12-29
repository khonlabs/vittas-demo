# 0053 The SDK for Java runs beside the OpenTelemetry of the app, and sends by itself

Status: accepted (2026-12-29). Does for Java what [ADR 0050](0050-run-beside-the-opentelemetry-of-the-app.md) and [ADR 0047](0047-send-what-is-not-confirmed-at-the-end.md) decided for JavaScript.

## Context

When an app had OpenTelemetry already, from the agent, its starter or Micrometer Tracing, the SDK for Java added its steps to those traces. The app's sampling and address then decided what Vittas got, and Micrometer keeps one of ten by default. The app's own data and its bill grew with steps that nobody asked for. An app that set up the global OpenTelemetry after the SDK did not start at all, because Java allows that only once.

The exporters of OpenTelemetry try for about five seconds and then drop a batch. They don't say what arrived, so a restart of Vittas lost data. They also brought two HTTP senders that could clash with those of the app.

## Decision

- **The SDK always has a pipeline of its own**, and never looks for another one. Its steps and those of the app don't see each other.
- **It offers itself as the global OpenTelemetry when the app is ready**, if the place is still free and no agent runs. Libraries and the app can then use the API, and their spans go to Vittas. By then every app has had its turn.
- **When the app sets a `traceparent` itself, that one wins.**
- **The SDK writes and sends OTLP itself.** `Outbox` keeps a batch until Vittas has confirmed it, up to 16 MB of each kind, and tries again after 1 to 5 seconds. `Protobuf` writes the format in about a hundred lines.
- OpenTelemetry still makes the spans, the lines and the metrics.

## Consequences

- An app with its own OpenTelemetry sends what it always did, and Vittas gets complete traces beside it. The two have different trace IDs, and such an app pays for both.
- Spans that the app makes with its own OpenTelemetry are not in Vittas.
- A restart of Vittas loses nothing.
- The starter no longer brings an exporter, so it can't clash with the one of the app.
- A new field of OTLP has to be written by us. The tests read what we send with the official classes.

## Alternatives not chosen

- **Add a processor to the app's OpenTelemetry.** Its sampling would still decide, and Micrometer has no place for one.
- **Keep the exporters and add a queue in front.** They don't say whether a batch was refused for good or can be tried again.

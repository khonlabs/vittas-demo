# 0038 Link metrics to requests with exemplars and the name of the process

Status: accepted (2026-12-27). Extends [ADR 0031](0031-keep-every-log-and-metric.md)

## Context

Logs, traces and errors led to each other by trace ID, and metrics led nowhere. Someone who saw that a payment took 3 seconds could not get to the request, and someone who looked at a slow request could not see that its process was short of connections. The project owner asked for all of them to be linked by trace ID.

A point of a metric is a total over many requests, so it cannot have one trace ID. There are also two kinds of numbers. A counter or histogram is used by the code of a request. A gauge, such as memory, is read on a timer and belongs to no request at all.

## Decision

- **Counters and histograms are linked with the exemplars of OpenTelemetry**: a few single measurements next to a point, each with a value, a trace ID and a span ID. They are stored in arrays of `metric_points`, with a bloom filter on the trace IDs.
- **Gauges are linked by process and time.** `requests` has the `instance` that `metric_points` already had, from `service.instance.id`. A trace shows what the process reported while it ran.
- **The SDK for JavaScript makes the exemplars itself**, because OpenTelemetry for JavaScript has none. It puts them into the OTLP request that the exporter of OpenTelemetry made. It keeps the 4 highest of each series, for at most 1,000 series.
- A step that measured something is sent even when it is short, as with logs, so that the link has a place to go to.

## Alternatives

| Alternative | Why not |
| --- | --- |
| The trace ID as an attribute of the metric | Every request becomes a series of its own, and a metric stops being a total. This is the usual way to bring down a system for metrics |
| Find the requests by time and service only | Many requests run at the same time, so the page would show ones that have nothing to do with the number |
| A table of its own for exemplars | One more table to fill, to expire and to count as usage, for data that is always read together with its point |
| Keep every measurement | It costs as much as a span for each one. The highest few answer the question that people have |
| Random measurements, as the exemplars of OpenTelemetry do by default for counters | A slow request in a thousand would almost never be among them |

## Consequences

- A metric leads to requests that explain it, and a request to its numbers, for any app that sends standard exemplars, also without our SDK.
- Not every measurement can be found from its request. The totals are still exact.
- Several workers that share one name for their process, as under PHP-FPM, show the readings of all of them together.
- The exporter of the SDK reads the JSON that OpenTelemetry wrote. A new version of OpenTelemetry could change it, and the tests with real apps would say so.

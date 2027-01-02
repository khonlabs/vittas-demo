# 0060 A stream takes as long as its caller waited for the answer

Status: accepted (2027-01-01)

## Context

The duration of a request was the length of its span. A connection that stays open for messages, such as server-sent events or a WebSocket, has a span of minutes or hours. In one real installation, a single route of an MCP server lifted the slowest 5% of a whole project from 35 ms to 5 minutes, and made up over 99% of its time by layer. Every one of its traces was kept as slow, an alert for slow requests would have fired, and a deploy was blamed when people only stayed longer.

One number stood for two things: how long the caller waited, and how long the connection stayed open.

## Decision

- **The duration of a request with an open-ended answer is the time until that answer began.** How long it stayed open after that is a number of its own, `stream_ms`. Every number about speed uses the duration: percentiles, alerts, detection, sampling and the time by layer
- **The SDK says when the answer began**, in `fw.answered_ms`, because only the app knows. [Answers that stay open](../adapters.md#answers-that-stay-open) has the rule, and `sdks/open-ended.json` has examples that the SDK of every language is tested with
- **An answer is open-ended by its status or its content type**: a WebSocket, or a type that is read while it is written. A page or a file that is sent in parts is not, because its caller waits for the last part
- **A `GET` is answered when the headers went out**, because it is a subscription and its first event may come hours later. **Every other method is answered with the first part of the body**, because it asks for something, and the library for MCP sends the headers before the tool runs
- **Without `fw.answered_ms`, an open-ended answer counts as answered at once.** That is for plain OpenTelemetry, which has no word for this. It can hide that one was answered late, but never makes a fast service look slow

## Alternatives

| Alternative | Why not |
| --- | --- |
| Leave streams out of the numbers about speed | Nobody learns that the login in front of a WebSocket takes 3 seconds |
| The first part of the body for every method | A subscription would look slower the less happens in the system |
| The headers for every method | A tool of an MCP server that takes 10 seconds would look answered after 3 ms |
| The time until the first byte for every answer | An export that sends its headers at once and then reads for 20 seconds really is slow |
| End the span when the answer began | A stream that breaks halfway would not fail, and its steps would have no request |
| Decide by the length, such as taking everything above a minute for a stream | A report that takes two minutes is slow, and a stream of ten seconds is not |

## Consequences

- A route of streams can be compared, with other routes and before and after a deploy
- The steps of a trace keep their full length, and the timeline shows where the answer began
- A problem after the answer began, such as long pauses between the words of an AI, is in no number about speed. Only the trace shows it
- A server that sends events with a content type of its own is measured as before
- Requests from before have the whole length as their duration

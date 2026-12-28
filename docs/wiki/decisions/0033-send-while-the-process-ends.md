# 0033 Send the last data while the process ends

Status: replaced by [ADR 0047](0047-send-what-is-not-confirmed-at-the-end.md) (2026-12-28)

## Context

The SDK sends spans and logs in batches, a second or more after they end. An error that nobody catches ends the process right away, so the error that hurts the most was the one that never arrived. Neither did the logs before it, nor anything of an app that fails while it starts.

Nothing asynchronous runs once a process exits, so `fetch` can't be used there. The first goal of the [adapters](../adapters.md) is that an app behaves the same as without the SDK.

## Decision

- **Look at the error without handling it.** `uncaughtExceptionMonitor` tells about it and changes nothing. Bun leaves out rejections there, so on Bun the SDK takes the rejection, records it and rejects again for Bun to find.
- **Send from a second thread while the first one waits for it.** This happens in the `exit` event, only when the exit code is not 0, and for no more than 2 seconds. By then the app has done everything it wanted to do.
- **The SDK remembers the last 512 spans and 512 logs that are not on their way yet,** because the batches of OpenTelemetry can't be read. Metrics are left out. They say little about the last seconds.
- **The error is a span under the work that caused it,** with `fw.uncaught`. It is not a new kind of data, so grouping, issues and alerts work without a change.

## Consequences

- A crash takes up to 0.1 seconds longer, or 2 seconds when the receiver doesn't answer.
- A batch that was on its way at that moment can still be lost. The error is never in it, because it ended last.
- Where threads are not allowed, such as with `node --permission`, nothing is sent and the app ends as usual.
- A process that is killed can't send anything. Whether an app is reachable at all is not something the SDK can tell.

## Alternatives not chosen

- **Handling `uncaughtException` and waiting for the batches** is the usual way. It keeps an app alive that should have ended, and it changes which handlers of the app run.
- **A synchronous request with `curl` in a child process** needs a program that small containers don't have.
- **Writing to a file and sending it at the next start** loses the data in a container, which starts with an empty disk.

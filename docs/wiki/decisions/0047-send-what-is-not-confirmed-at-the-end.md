# 0047 Send what Vittas has not confirmed when the process ends

Status: accepted (2026-12-28). Takes the place of [ADR 0033](0033-send-while-the-process-ends.md).

## Context

ADR 0033 sends the last data from a second thread when a process ends with an exit code other than 0. Two things were still lost:

- **The last second of every deploy.** A server that is told to stop often calls `process.exit(0)` as soon as it is closed. Its last spans and logs were on their way or still waiting, and the exit code was 0.
- **A batch on its way during a crash.** The SDK sent it with the exporter of OpenTelemetry, which doesn't tell what has arrived.

## Decision

- **The SDK sends by itself and remembers every batch until Vittas has confirmed it.** While Vittas is away, the batches wait, up to 16 MB of each kind.
- **A second thread sends what is not confirmed** in the `exit` event, while the first one waits for no more than 2 seconds. It does so when the exit code is not 0, and also after SIGTERM or SIGINT, whatever the code is.
- **An app waits at most once.** When it already waited 2 seconds for a flush, nothing more is tried.
- **While Vittas is known to be away, nothing is tried at the end.** An app must not end more slowly because of us.
- The same batch can arrive twice then. The receiver recognizes it by its hash.
- These stay as they were in ADR 0033: the SDK looks at an error without handling it, the error is a span with `fw.uncaught` under the work that caused it, and the last 512 spans and 512 logs that are in no batch yet are sent as well.

## Consequences

- Spans and logs of the last second survive a normal deploy. Ending then takes about 70 ms longer on Node.js and 15 ms on Bun, and only when something is not confirmed.
- What waits for Vittas to come back is lost when the app ends before that.
- The second thread doesn't use the certificate and further headers from the variables of OpenTelemetry. `NODE_EXTRA_CA_CERTS` works for the certificate.
- Up to 30 seconds of metrics can be missing at the end, because OpenTelemetry reads them asynchronously.
- A process that is killed can't send anything.

## Alternatives not chosen

- **Delay `process.exit`** until everything has arrived. It changes what the function does for the app, and `process.exit` never returns.
- **Write to a file and send it at the next start.** A container starts with an empty disk.

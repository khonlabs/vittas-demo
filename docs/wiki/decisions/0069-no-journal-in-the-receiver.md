# 0069 No journal on disk in the receiver

Status: accepted (2027-01-02). Adds the numbers to what [ADR 0046](0046-refuse-data-instead-of-splitting-traces.md) says about a queue on disk

## Context

The receiver answers 200 as soon as it holds the data in memory, so an app never waits for a trace to be complete. Then the SDK forgets what it sent. Whoever kills the receiver after that, or the power, takes that data away. `docker compose stop` and an update don't, because the receiver writes what it has before it ends.

We measured how much it is. A real receiver with the real databases got traces at a steady rate, was killed three times and started again. Then we compared what it had confirmed with what was in ClickHouse.

| Traces per second | Ended with | Requests confirmed | Lost | For each time |
| --- | --- | --- | --- | --- |
| 50, services send up to 5 s apart | SIGKILL | 4,564 | 1,568 | 5.6 s of traffic |
| 1,500, whole traces | SIGKILL | 102,253 | 67,391 | 8.1 s of traffic |
| 50, services send up to 5 s apart | SIGTERM | 4,984 | 0 | Nothing |

No request was counted twice. After its last part was confirmed, a trace was only in memory for 3.4 s (p50), 8.5 s (p95) and 8.7 s at most. Other programs used the machine too, which makes the second row worse than it would be alone.

While ClickHouse is down, everything that arrived since then is only in memory, up to the ceiling.

## Decision

**The receiver keeps nothing on disk.** What it holds when it is killed is lost: 5 to 8 seconds of traffic when ClickHouse works.

A journal had to be simple to be worth that, and one that keeps the numbers right isn't:

- **Some of what it has read again is stored already.** A third of what the receiver had confirmed in the 12 seconds before it was killed was in ClickHouse, and new batches have new tokens, so ClickHouse would count them again. Too many requests is worse than too few, because that is the number that must never be wrong. So the journal also has to know which spans, log lines and metrics each batch had, and which batches are stored
- **Parts of it can't be deleted in order.** A trace waits up to 60 seconds and a batch until ClickHouse is back, so each file has to stay until the last thing in it is stored
- **It reads again what killed the process.** When a request took all the memory, the receiver would end again at every start, so it has to count its tries and leave something out
- **It has to work when the disk doesn't.** A slow or full disk must not refuse data, so there are two ways through the most important code, and the second one only runs when things are bad already

That is a second small database inside the part of Vittas that has to be the simplest. We didn't build one to measure its throughput, because it failed on being simple.

## Alternatives

| Alternative | Why not |
| --- | --- |
| Keep the requests as they came, and ask ClickHouse at the start which traces it has | The cheapest one that works for whole traces. But logs and metrics have no trace to ask for, and of a trace that was stored in parts it loses the rest or counts it twice |
| Answer only when the data is in ClickHouse | The SDK would wait 3 to 60 seconds for each answer. It gives up after a few, and then sends the same again |
| A message broker in front of the receiver | One more thing with a disk to look after. ADR 0046 |
| Write only what is left to a file when the receiver is asked to stop | Helps when it stops while ClickHouse is down, and with traces that a restart cuts in half. It doesn't help when it is killed, so it is a decision of its own. It is small enough to add when somebody needs it |

## Consequences

- The charts have a dip of up to 8 seconds where the receiver was killed. Errors that only happened in those seconds are missing
- An installation that can't accept that has to keep the data on the side of the sender, such as with an OpenTelemetry Collector that has a queue on disk. That one only sends again what wasn't confirmed, so it helps while the receiver is away and not with what was confirmed
- Look at this again when a receiver gets killed often. The first question is then why that happens

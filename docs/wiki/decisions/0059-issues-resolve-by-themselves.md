# 0059 Issues resolve by themselves when their problem has ended

Status: accepted (2027-01-01)

## Context

Only a person could resolve an issue. On three real backends, 8 of the 12 open issues about slower routes no longer held, because a later deploy had fixed the route or because it had never been slower. Whoever opens such a list can't tell what still needs them, and stops opening it.

The worker already knew the answer. It measured every minute whether a regression was still there, but only used it to update when it was last seen.

## Decision

- A detector returns what it found and also which of its open issues are over. The worker resolves those, and the page says since when it has been back to normal instead of who resolved it
- It needs proof that the problem has ended. No requests, or too few, prove nothing and leave the issue open
- The proof may be weaker than the one that opened the issue, 95% instead of 99.9%, because an issue that was resolved too early opens again by itself
- Issues that someone ignored stay ignored, and errors are never resolved by themselves
- A slow external service is one issue for each service that waits for it, with all routes in its evidence. Ten routes that wait for the same outage are one thing to look at

## Alternatives

| Alternative | Why not |
| --- | --- |
| Resolve whatever was not seen for some days | Hides a real problem of a route that is called on Mondays, and keeps a fixed one for days |
| Resolve when the detector no longer finds it | The detector asks whether it is sure that a route got worse. Being less sure is not being fixed, so an issue at the limit would open and close all day |
| Add a third status, such as "recovered" | Everyone who reads issues would have to know it, and there is nothing to do about one that recovered or one that was resolved |

## Consequences

- An issue can open and resolve several times when a problem comes and goes. It stays one issue, and its page says when it came back
- A problem that only shows under load can look over at night. It opens again the next day

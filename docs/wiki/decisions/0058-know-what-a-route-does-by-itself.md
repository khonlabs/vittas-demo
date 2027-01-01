# 0058 Know what a route does by itself before blaming a deploy

Status: accepted (2027-01-01). Adds to [ADR 0013](0013-compare-deploys-with-confidence.md)

## Context

ADR 0013 compares the requests before and after a deploy as if each one were independent of the others. In the simulation that was right, and there was no false alarm in 30 days. On three real backends, 8 of 12 routes that were reported as slower were as fast as before a day later. There were two reasons.

- **A new process is slow for a number of calls, not for a number of minutes.** It compiles code and fills caches as it is called. We skipped the first 2 minutes. A route that is called once a minute had seen 2 calls by then, and needs about 50
- **Requests within a few minutes are slow together**, when a backup runs or a neighbour on the same machine is busy. A thousand of them look like certain proof, and are one observation

The worker also looks every minute, so a route only has to look slower once. The evaluation looked once at the end of the day, which hid all of this.

## Decision

- Measure how much the average of 10 minutes differs from the others in the 7 days before the deploy, beyond what chance explains, and add it to the margin of error. Only periods with the same version are compared with each other, so an earlier bad deploy doesn't make a route look restless
- Fit the requests since the deploy to `speed = settled x (1 + c / square root of calls)`, and only call a route slower when the settled speed is. The fit uses the lowest end that explains the requests about as well as the best one
- Give the simulated systems both effects, and let the evaluation look at every system again and again through the day, as the worker does

## Alternatives

| Alternative | Why not |
| --- | --- |
| Skip more minutes after a deploy | No number of minutes fits both a route with 10 calls a second and one with a call a minute |
| Skip the first 50 calls of each route | Hides a real slowdown of a quiet route for an hour, and the number depends on the app |
| Only report a route that is slower than anything in the last 7 days | Nothing is found for a week after one bad deploy |
| Also compare stretches of 2 hours with each other, for routes that are slow for an hour at a time | No false alarm was left on such routes, but it found 5 of 32 real slowdowns there instead of 18 |
| A straight line through ln(speed) over the same axis | Simpler, but it settles 20 to 45% too high when a route starts at four times its usual speed |

ADR 0013 rejected learning from several days because it doesn't work on the first day and is hard to explain. Both are still true of a model that decides what is normal. Here the days before only widen the margin of error, and without them the comparison is the same as before.

## Consequences

- In a simulation of random routes with both effects, a deploy that changed nothing was blamed on 0.7% of the routes instead of 7.7%. A route that got twice as slow was found in 30 of 37 cases instead of 33, usually within half an hour
- A route that got 1.5 times slower and goes up and down a lot is found later or not at all
- A route that is slow for an hour several times a day can still be blamed on a deploy, about 1 time in 60
- Comparing reads 7 days of a route, but only for routes that look faster or slower

# 0065 Blame a deploy only when chance is a poor explanation

Status: accepted (2027-01-01), extends [ADR 0024](0024-blame-only-what-changed-with-the-deploy.md)

## Context

An error got the last deploy as its likely cause when it was first seen within 24 hours after it. A team that deploys every weekday always has such a deploy, so 71% of the errors that have nothing to do with one named it anyway, and 78% for a team that deploys three times a day. The page then said "Started after 1.1.0 was deployed", and someone at night rolled back a good version.

[ADR 0024](0024-blame-only-what-changed-with-the-deploy.md) clears a deploy afterwards, but it needs at least 5 errors and many good requests before them. Most new errors happen once or twice.

## Decision

- Ask how likely it is that a problem which can start at any moment is first seen this soon after the deploy. That is the good requests on the new version until the error, divided by those on the version before. Blame the deploy when it is **5% or less**
- Count **requests of the routes that the error happens on**, because other routes never reach that code, and a quiet night says nothing. An error outside of a request counts all requests of the service. Repeated queries and slow external services count time, because they are found in stretches of time
- Count only what came since the deploy before. Each deploy then answers for a twentieth of the time that its predecessor ran, so all of them together get at most 5% of the unrelated errors, whatever the rhythm
- On a **route that is new with the deploy** nothing could fail before, so the route itself has to be called soon after the deploy, by the same measure
- When CI says which files changed and one of them is in the stack, multiply the chance by how often deploys of this service change that code anyway. Because a deploy can now look guilty in two ways, the limit is 2.5% then
- An error that the app **handled** is blamed only on a deploy that changed the code it came from, and one from the **background** on none. When a handled error begins to fail requests, it starts anew at that moment: `issue.worsened_at` has the time, and evidence and cause are decided again
- All others say when they started and not why: "First seen 23 h 56 min after 1.1.0 was deployed"

## What it does

`bun run eval:blame` measures the decision with 20,000 errors for each number, on a route with 2,000 requests a day, fewer at night. The errors that no deploy brought start with any request.

| Deploys | Unrelated errors blamed, within a day | Unrelated errors blamed, now | Found when every request fails | 1 in 20 fails | 1 in 200 fails |
| --- | --- | --- | --- | --- | --- |
| Once a week | 14% | 5.0% | 100% | 100% | 97% |
| Three times a week | 43% | 5.0% | 100% | >99% | 68% |
| Every weekday | 71% | 5.0% | 100% | 99% | 47% |
| Three times every weekday | 78% | 5.0% | 100% | 76% | 18% |

When CI says which files changed, 3.8% to 4.0% of the unrelated ones are blamed. A team that deploys three times every weekday then finds 85% and 28% in the last two columns.

Seven shops of the [evaluation](../evaluation.md#with-the-later-rule-for-blaming-a-deploy) show the same on real apps. No report names a wrong deploy any more, and 2 of 10 about a code change name none, because that deploy came 5 minutes after another.

## Alternatives

| Alternative | Why not |
| --- | --- |
| Within an hour | Blames 13% for a team that deploys three times a day, and finds only half of the rare errors of a team that deploys once a week |
| Count hours instead of requests | A route that is called twice a day breaks with the deploy and is seen hours later. At night the same hours have a tenth of the requests |
| Blame every deploy that changed a file in the stack | Some files are in nearly every stack and nearly every deploy. In the histories of six public backends, up to 18% of errors at any place would be blamed on the deploy of that day, and up to 20% together with the rule above |
| Count all requests since the error was last absent, also from before the deploy before | A route that was fine for a month then blames every one of ten deploys in a day |
| Show how likely it is | Nobody at night can do anything with "74%" |

## Consequences

- A rare error that a deploy did bring may name no deploy. Its page still says how long after the deploy it was first seen, so nothing is hidden
- A route with fewer than 20 requests between two deploys can't prove anything, and neither can a deploy that follows minutes after another. Changed files from CI help with both
- Two more queries for each error with something new and a deploy in the 24 hours before it, and four on a new route
- The limit is a promise about errors that start at any moment. An outage that begins with the deploy by chance is still blamed on it

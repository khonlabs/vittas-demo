# 0045 A deploy is a change of the version that runs

Status: accepted (2026-12-28)

## Context

A deploy was a version never seen before, with one row for each project, service, environment and version. Going back to an older version was therefore no deploy. The charts had no marker, a problem that the rollback had fixed kept being seen, and a report from CI wrote "Roll back to v1" on the first deploy of v1, listed before v2.

[ADR 0025](0025-version-from-the-code.md) makes this common, because older code gives the older version again. Rolling back is also what people do right after Vittas names a bad deploy, so it is the moment when the answer has to be right.

## Decision

A deploy is a change of the version that runs. The same version can be deployed many times, but two neighboring deploys of one service in one environment never have the same version.

- **A version never seen before** is a deploy at its first request, as before.
- **An older version that took over again** is a deploy at its first request after that. The worker adds it when all of this holds:
  - The version deployed last answered alone for at least 5 minutes and 20 requests
  - It then stopped, at most 24 hours ago, and the older one has answered alone for at least 5 minutes and 20 requests
  - No process of the older version from before still answers. Otherwise it never went away, as at the end of a canary release
- **A report from CI** adds its details to the deploy of the same version right before or right after it. Every other report is a new deploy, so it never changes history.
- CI and the worker see the same deploy at about the same time. Both lock the row of the project, then compare with what is there.
- A report can leave out the environment. It goes to the one that the service ran in during its last 7 days. When there are several with a name, the receiver refuses it and says which ones to choose from.

## Consequences

- We would rather miss a rollback than invent one. Without a report from CI, these are missed:
  - A blue-green switch, or a tool that starts the stopped container again. The same process answers, as after a canary release
  - A rollback with fewer than 20 requests on either side, or where nobody called the service for a day
- A rollback shows up about 5 minutes late, but at the right time.
- Whatever looks for "the deploy of this version" has to say when. `deployAt` in `packages/core/src/deploys.ts` answers it for requests and issues.
- The version that runs now can be older than the one deployed before it. `runningVersion` tells which one it is, and decides whether a problem is still there.

## Alternatives not chosen

- **Compare the last request of each version**, without looking at the time in between. One late request of a canary would become a deploy.
- **Make every process that starts a deploy** when its version differs from the last one. A restart during a rolling update would add deploys back and forth.
- **Only trust reports from CI.** Small teams rarely set that up, and going back often happens in the panel of the host, where no CI runs.
- **Keep one row for each version and move its time.** The comparison of the first deploy would be lost, and issues would point at a deploy that came after them.

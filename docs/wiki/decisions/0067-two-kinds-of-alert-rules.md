# 0067 An alert rule is about a level or about what is new

Status: accepted (2027-01-02)

## Context

Every rule had one value, one limit and one window, and made incidents that open and close. That fits neither of the two questions that a team has.

**"Is it bad now?"** was answered with at least 20 requests, or 5 failures. Chance alone crosses a limit often, because a rule is asked every minute. An app that always fails 2% of 40 requests in 15 minutes got 125 false alerts a week from the recommended rule above 5%.

**"What is new?"** was a count of new errors in a window. It had to pretend that a new error ends, and it knew nothing about the other kinds of issues that Vittas finds. It looked for the errors that were first seen in the window, so one that was found later than that, such as after the worker was stopped for more than 3 hours, was never told.

## Decision

A rule has one of two kinds, and each only has the fields it needs.

- A **level** is the failure rate, the response time or uptime. It has an incident and tells when it is back to normal
- An **event** is a new issue of the kinds that the team chose. It happens once, has no incident and no limit, and nothing tells that it is over

**A level alerts when chance is a poor explanation.** Of an app that is right at the limit, fewer than 1 in 500 windows look this bad. Response time asks the same about requests that take longer than the limit, of which 5% are allowed. Between "above for certain" and "not above", the rule is unsure: it opens nothing and closes nothing. Only minutes that are over and settled count.

**An issue and the fact that a rule has to tell it are saved in one transaction**, in the table `alert_issue`. A job then sends the first one at once, and what follows within 5 minutes together.

The first recommended rule is the one about new issues.

## What it does

Both rules on the same simulated traffic, above 5% over 15 minutes. False alerts are counted over 40 weeks, and outages over 400 runs of an app that fails nothing before.

| | With a minimum of 20 requests | With certainty |
| --- | --- | --- |
| False alerts a week at a steady 2%, with 25, 40, 75, 150 and 300 requests per window | 83, 125, 78, 27 and 3 | 0 |
| The same at a steady 1% | 29, 46, 12, 0 and 0 | 0 |
| 3 requests per window, all fail | 83% noticed within an hour, half within 32 minutes | 100%, half within 14 minutes |
| 10 requests, 20% fail | 38% within an hour | 39% within an hour |
| 40 requests, all fail | Half within 1 minute | Half within 4 minutes |
| 40 requests, 20% fail | 100% within an hour, half within 4 minutes | 97%, half within 17 minutes |
| 150 requests, 20% fail | Half within 4 minutes | Half within 10 minutes |

The last three rows are the price of silence on a normal day.

`alert.simulation.test.ts` in `packages/core` keeps the number honest: at most one false alert a month with 3 to 300 requests per window.

## Alternatives

| Alternative | Why not |
| --- | --- |
| A higher minimum of requests | Small apps, which Vittas is made for, would hear nothing at all. A large outage on few requests is as certain as a small one on many |
| Alert when several windows in a row are above | Windows next to each other share nearly all of their requests, so they repeat the same accident |
| Learn what is normal for the app | Nobody can say why it alerted. A limit is a promise that people can read |
| Less certainty, such as 1 in 100 | Every minute is another chance to be wrong, so that gives messages that people learn to ignore |
| One message for each new issue | A bad deploy brings ten at once, and a chat with ten messages is read by nobody |
| Look for new issues on every run, as before | Needs a window to look back, and either forgets or repeats whatever happens at its edge |
| A message when an issue is resolved | Someone on the team did that and knows it |

## Consequences

- An outage of everything is noticed 3 minutes later on 40 requests per window. Its errors are new issues, which are told within seconds of being found
- A failure rate slightly above the limit on little traffic stays unsure. The page says so, with the counts
- Rules about new errors from before this change become rules about new issues of the kind Error. Their past incidents are deleted, because an event has none
- The body of a webhook has `issues` instead of `errors` for new issues, and `event` is `newIssues`
- A new kind of event, such as a deploy, is a condition and a place that queues it. It needs no window, limit or incident

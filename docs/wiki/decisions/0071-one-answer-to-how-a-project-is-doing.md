# 0071 One answer to how a project is doing

Status: accepted (2027-01-02)

## Context

"Everything looks fine" stood above 276 requests of which all had failed. An app that answers 500 from its own error handler throws nothing, so there was no issue, and the headline of the overview only looked at issues. It said the same while an app had gone silent, and while the worker of Vittas was stopped and nobody looked at all. With an older regression open, the headline named that one during an outage. The page of all projects had rules of its own, and an AI assistant got numbers without an answer.

## Decision

- **One function answers it.** `situationOf` in `packages/core` takes everything that is known and returns the one thing to say. The overview, the page of all projects, the project menu, the empty list of issues and `get_overview` of the MCP server show its answer
- **It is about now**, whatever period the page shows. A period in the past has its numbers as its headline, with how things are now below
- **The worst comes first:** an address is down, most requests fail, the app went silent, a deploy made something worse, some requests fail, open issues, firing alerts, too few requests to tell, Vittas itself does not look, nothing came in and nobody knows if that is normal. Only then it is fine
- **Failures need the certainty of the alert rules** ([ADR 0067](0067-two-kinds-of-alert-rules.md)), against limits of 50% and 5%. It goes back minute by minute, up to an hour, until chance can't explain the share anymore. 1 failed request of 3 is not an outage, and it is not called fine either
- **Silence is judged by the same time on the 56 days before it.** An app with a rhythm is missed right away: it is at least 28 days old, each weekday was the same in all of these weeks, and on this one it always had at least 10 requests in as long as it is silent now. Any other app is missed once nothing came in for so many days that chance explains it in fewer than 1 of 500 cases, by the rule of succession. Until then the page only says since when nothing came in, and what to check
- **Requests and jobs are judged apart**, so a queue that stopped shows while requests go on
- Sample data never counts as silent
- **A fault of Vittas is never put on the app.** While its disk is full or all of it stopped, silence says nothing about the app, and the answer says which of the two it is and what to do. On a full disk, failures from before it are not about now either. When only some of its jobs are late it says that it is behind, and when it can't get out to an address that it checks it says that it has no network. A silence still counts then

## What it does

Simulated, 5,000 to 20,000 looks for each number.

| | 1 request in 5 minutes | 1 a minute | 5 a minute | 50 a minute |
| --- | --- | --- | --- | --- |
| A full outage is called that after | 29 minutes | 8 minutes | 2 minutes | 1 minute |
| Before that, some requests fail after | 8 minutes | 3 minutes | 1 minute | 1 minute |

A healthy app that always fails 1 to 3% of 6 to 3,000 requests an hour looks like failing in at most 0.02% of the looks.

How many of the silences of an app that is used on random days are wrongly called unusual, out of about 800 to 36,000 for each number. The first rule asked only for the same weekday and for two thirds of all days. The second one is this one with 28 days instead of 56.

| Used on | Rule | After 7 days | 14 days | 28 days | 42 days | 60 days |
| --- | --- | --- | --- | --- | --- | --- |
| 5 of 10 days | First | 59% | 18% | 2.7% | | 1.4% |
| | Second | 0% | 0.4% | 0.4% | 0.4% | 0.3% |
| | This one | 0% | 0.5% | 0.5% | 0.4% | 0.4% |
| 8 of 10 days | First | 94% | 76% | 51% | | 41% |
| | Second | 0% | 0.5% | 0.7% | 0.8% | 0.7% |
| | This one | 0% | 0.5% | 0.6% | 0.5% | 0.6% |
| 9 of 10 days | First | 99% | 90% | 73% | | 66% |
| | Second | 0% | 0.5% | 6.3% | 6.3% | 6.1% |
| | This one | 0% | 0.2% | 5.8% | 2.0% | 1.0% |
| 19 of 20 days | Second | 0% | 0.1% | 25% | 26% | 26% |
| | This one | 0% | 0% | 25% | 12% | 7% |

An app that is used on almost every day has few silences, so a wrong one stays rare. Whatever the share of its days is, an app that is 8 weeks old gets at most one in 150 days. With 28 days that was one in 75.

An app that had requests on every day and then stops for good is missed after 5 minutes once it is 28 days old. One that is 14 days old is missed on the third day, and one that is 7 days old on the fifth. One that works on weekdays is missed on the seventh day when it is 14 days old.

## Alternatives

| Alternative | Why not |
| --- | --- |
| Open an issue for requests that fail without an error, and keep looking at issues only | It needs the worker, which may be what is broken, and comes a minute later. It may still be worth having for its history |
| Judge the period on the page | An outage that began 10 minutes ago is 3% of the last 6 hours |
| A fixed window of 15 minutes | Says for 7 minutes too long that an outage goes on, and sees too little of a quiet app |
| Learn the traffic per hour with a model | Nobody can check why it says so. "Usually 200 requests at this time" can be looked up on the chart |
| Call every silence unusual after a week, as the first rule did | Most silences of an app that is used now and then were called an outage |
| The swings that detection learned for each route | They say how much a route gets slower and faster by itself, and nothing about how often it is called |

## Consequences

- Reading it costs two small queries for each project, and a third one while it is silent. They read `request_stats_1m`, which has one row for each route and minute
- When clocks change, a silence is compared with an hour earlier or later for a few weeks. An app that starts its day with a burst can look silent for that hour in the first week
- After a day that was quiet at this time, such as a long outage, an app is missed on the second day and not right away. That lasts 8 weeks. The longer a silence, the fewer earlier days were quiet for as long, so an outage of two hours hides a new one for about two hours
- A public holiday is called silent. That is unusual, and the page says no more than that
- An app that loses most of its traffic but not all is not silent
- The numbers of open errors on the cards of projects are gone. The one sentence replaces them

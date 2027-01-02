# Uptime

Vittas calls the addresses of a project on a schedule and keeps whether each one answered and how long that took. Everything else in Vittas comes from the app, which says nothing once it is down.

It is the basic version on purpose. It doesn't check from several places, read the content of a page or have a public status page.

## What counts as up

- An address is up when it answers with a 2xx status within 10 seconds, after following redirects
- Every call opens a new connection. One left from the last call would hide an expired certificate or a broken domain name
- An address is checked every 1, 5 or 15 minutes. After the worker was stopped, it checks once and doesn't make up for the ones it missed. The page shows that time as not checked, not as down

| The page says | When |
| --- | --- |
| Waiting | It was never checked |
| Up | The last check got an answer with a 2xx status |
| Failing | The last check failed, and the next one comes 30 seconds after it started |
| Down | That one failed too. The outage starts at the first of the two |
| Unknown | Two checks in a row are missing, because the worker was stopped or had no network |

**Only a second failed check means down**, so an app that restarts within half a minute wakes up nobody. It still counts as one failed check in the percentage, because its users noticed it too. An outage is told about 50 seconds after the first failed check, and at most a minute and a half when the address is silent. With a check every minute, that is between 1 and 2.5 minutes after the app went down. The message names the minute of the second failed check.

## When Vittas is offline itself

A failure without an HTTP status could be the network of Vittas. Then every address of every team would go down and come back. So `online-check.ts` in the worker asks whether another server can be reached at that moment. Until one can, the failure isn't saved, and the address is checked again 30 seconds later.

- The places it tries are the email server, the webhooks of the organization, and its addresses that answered lately. Vittas opens a connection there and sends nothing. So it needs no service that nobody here chose, and it works without internet access
- A webhook whose last message was given up is left out. One that is gone for good would make Vittas look offline forever
- After two missing checks an address is `unknown`, and the overview of its project says that Vittas can't get out in place of calling everything fine
- The address itself is tried first. When its server takes a connection or refuses it, the network is fine
- A place on the internet says nothing about an address in the private network, and the other way round
- A place on the same server as the address, or on the machine that runs Vittas, says nothing either. A server that dies takes all of its addresses along, and that has to be told
- Without any place left to compare with, the failure counts. A false alarm is better than an outage that nobody hears about
- When everything else that was known is down at the same moment, it looks as if Vittas were offline. Addresses count as answered lately for two intervals and a minute, so with a check every minute such an outage is told up to 3 minutes late. While a webhook or the email server can be reached, it is told at once

## What it can't tell

- The only place that calls is the server that runs Vittas. An address that people can reach and Vittas can't is down here
- When Vittas runs on the same server as the app, both go down together and nobody is told. Put Vittas somewhere else, or have a service outside check that one server

## Choosing an address

- An address on the list of [health checks](decisions/0021-hide-health-checks-when-reading.md), such as `/health`, keeps the calls out of the numbers of the project. Calls to other addresses count as requests when their app sends traces. The `user-agent` of a call is `Vittas uptime check`
- In Docker, `localhost` is the worker itself. Use the public address, or `host.docker.internal` for an app on the same server

## Where the results are

`uptime_check` and `uptime_result` are in PostgreSQL, not with the telemetry in ClickHouse. An address adds one row a minute at most, and deleting a check or a project deletes its results with it. Results are kept for 7 days, which is also the period of the percentage on the page.

`check-uptime` in the worker looks every 5 seconds for what is due and calls up to 200 addresses at once, at most 50 of one organization. An address that doesn't answer keeps one place for up to 18 seconds. A place that gets free goes to the organization that has the fewest, so the checks of one never wait for those of another. An organization can have 200 addresses. `probe.ts` makes the call and names the reason of a failure.

## Alerts

A rule with the value `down` sends a message when an address goes down and another one when it is up again. See [Alerts](alerts.md#rules).

## Security

- Only an organization owned by the person who installed Vittas can check an address inside the private network. For others the check fails and says so. Vittas shows the status and the time, never what the address answered. The rules are in [Alerts](alerts.md#security)
- Everyone in the organization sees the address. One with a username and password is refused

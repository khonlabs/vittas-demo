# Uptime

Vittas calls the addresses of a project on a schedule and keeps whether each one answered and how long that took. Everything else in Vittas comes from the app, which says nothing once it is down.

It is the basic version on purpose. It doesn't check from several places, read the content of a page or have a public status page.

## What counts as up

- An address is up when it answers with a 2xx status within 10 seconds, after following redirects
- A failure is tried once more after 3 seconds, and only the second answer counts. A single lost packet is not an outage
- Every call opens a new connection. One left from the last call would hide an expired certificate or a broken domain name
- An address is checked every 1, 5 or 15 minutes. After the worker was stopped, it checks once and doesn't make up for the ones it missed. The page shows that time as not checked, not as down

## What it can't tell

- The only place that calls is the server that runs Vittas. When its own network fails, every address looks down
- When Vittas runs on the same server as the app, both go down together and nobody is told. Put Vittas somewhere else, or have a service outside check that one server

## Choosing an address

- An address on the list of [health checks](decisions/0021-hide-health-checks-when-reading.md), such as `/health`, keeps the calls out of the numbers of the project. Calls to other addresses count as requests when their app sends traces. The `user-agent` of a call is `Vittas uptime check`
- In Docker, `localhost` is the worker itself. Use the public address, or `host.docker.internal` for an app on the same server

## Where the results are

`uptime_check` and `uptime_result` are in PostgreSQL, not with the telemetry in ClickHouse. An address adds one row a minute at most, and deleting a check or a project deletes its results with it. Results are kept for 7 days, which is also the period of the percentage on the page.

`check-uptime` in the worker looks every 5 seconds for what is due and calls up to 200 addresses at once, at most 50 of one organization. An address that doesn't answer keeps one place for up to 23 seconds, and every place that gets free is filled at once. `probe.ts` makes the call and names the reason of a failure.

## Alerts

A rule with the value `down` sends a message when an address goes down and another one when it is up again. See [Alerts](alerts.md#rules).

## Security

- Only an organization owned by the person who installed Vittas can check an address inside the private network. For others the check fails and says so. Vittas shows the status and the time, never what the address answered. The rules are in [Alerts](alerts.md#security)
- Everyone in the organization sees the address. One with a username and password is refused

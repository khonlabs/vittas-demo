# Alerts

Admins set rules for the whole organization. The worker evaluates them every 30 seconds and sends messages by webhook or email. Why alerts belong to the team is in [ADR 0037](decisions/0037-alerts-belong-to-the-organization.md), the reasons for how they are delivered are in [ADR 0015](decisions/0015-deliver-alerts-at-least-once.md), and what the installer has to set is in [Installing and operating](operations.md).

## Whose setting it is

| Setting | Counts for | Who changes it | Where |
| --- | --- | --- | --- |
| Rule for all projects | Every project, also ones created later, but not sample data | Admins | Alerts, in any project |
| Rule for one project | That project, all routes or one | Admins | Alerts, in that project |
| [Destination](#destinations) | Every rule and monthly limit that uses it | Admins | Organization settings, Notifications |
| Emails that go to everyone | Only your own inbox, for each organization | Each person | My account |

A rule for all projects watches each one on its own, with its own incident and its own message (`alert_incident` has the project). The worker finds the projects in `activeWatches`, and the page of a project in `listAlerts`. Turning such a rule off or changing it counts in every project.

## Rules

| Value | Alerts when | Data it needs |
| --- | --- | --- |
| `p95`, called "Response time" | It goes above the limit (ms) | At least 20 requests in the window |
| `errorRate`, called "Failure rate" | It goes above the limit (percent) | At least 20 requests, or at least 5 failures |
| `newError` | At least that many new errors appear. One that is new and came back in the same window counts once | None |
| `down`, called "Uptime" | An address that Vittas [checks](uptime.md) is down, which takes two failed checks in a row | A check in the last 35 minutes |

- A window is 15, 30 or 60 minutes and moves a minute at a time. Values come from `request_stats_1m`, which counts every request, so they don't change with the [sampling policy](sampling.md)
- A rule for all routes leaves out [health checks](decisions/0021-hide-health-checks-when-reading.md), which would keep the failure rate low while users see errors. A rule for the route of a health check works like any other
- A rule watches one environment, or all of them together. A new rule starts with the one that [users are on](ui.md#environments), so tests on staging wake up nobody. For all of them together, many requests on staging can hide a problem in production, so that is only the start when a project would otherwise be left out. A project without the environment of the rule is not watched, and the form and the list of rules say so
- `down` has no environment, because it is about an address
- An incident ends when the value stays below the limit for 5 minutes, so a value hovering around the limit gives a single message
- Too little data doesn't mean all is well, so it neither opens nor closes an incident. After 3 hours without data the incident closes quietly, without saying that things are back to normal
- `newError` can't go back to normal. When it ends, another message is only sent if other new errors appeared after the first one
- `down` has no route, limit or window. Every address has its own incidents, so a second one that goes down is not hidden behind the first
- A rule starts watching when it is created, turned on again or given a new condition (`watching_since`). Turning it off or changing its condition ends an open incident right away and drops messages that haven't arrived. If the new condition is still broken, a new message comes with the next evaluation
- Changing only the name or the destinations doesn't disturb an incident. A waiting message to a place that was taken away is dropped
- A project that moves to another organization takes its own rules along. They start watching over and send to everyone there, because the old destinations belong to the old team. Rules for all projects of the old organization stop watching it

## Destinations

| Kind | Goes to | Name |
| --- | --- | --- |
| `everyone` | Each member by email, at their address of that moment | The name of the organization. Every organization has exactly one |
| `webhook` | One URL | Given by the admin, such as `#backend` |
| `email` | One address, such as a shared inbox | The address |

- Rules and the monthly limit choose from the same list with `components/destination-picker.tsx`, which can also add one without leaving the form
- A rule needs at least one destination. The last one of a rule can't be deleted, and the answer names the rule
- Everyone and email need [email](operations.md#alerts) to be set up for the server. Until then the form offers webhooks and says why
- The test of everyone goes only to the person who presses it. [Limits](operations.md#accounts) keep tests from flooding an address
- An organization has each address once. Upper and lower case are the same for an email, but not for a URL

## Templates

No rule is on by default, because only people know where a message should go. Instead, the alerts page offers templates in `apps/web/src/features/alerts/templates.ts`. A template fills in the whole form except the destinations. A new rule starts with those of the latest one, or with everyone. It is for all projects, unless the project has sample data.

| Template | Condition over 15 minutes | For |
| --- | --- | --- |
| New error, recommended | 1 new error or more | Hearing about a bug within a minute of its first request |
| Requests are failing, recommended | Failure rate above 5% | Errors that users are seeing right now |
| Requests are slow, recommended | Response time above 1 second | A wait that people notice |
| App is down, recommended | An address is down | The one problem that an app can't report itself |
| Major outage | Failure rate above 25% | A second, louder destination |
| Many new errors at once | 5 new errors or more | Teams that find a message for each new error too much |

- The failure rate and response time are two of the four golden signals. The [guide of New Relic](https://docs.newrelic.com/docs/more-integrations/terraform/terraform-intro) alerts on both, and also at 5% failures. A message for each new error is an example in the [docs of Sentry](https://docs.sentry.io/product/new-monitors-and-alerts/alerts/best-practices)
- The page lists the templates whose value no rule watches on all routes, at least in the environment that users are on. A rule that is turned off counts as watching, because someone chose that. **Start from** in the form always has every template
- A rule doesn't remember its template, so changing a template changes no rule
- Low traffic is another golden signal, but has no template. An app that is down sends nothing, and [too little data](#rules) never opens an incident, so `down` is the value that notices it

## The preview has to match what people really get

The rule form says how often the rule would have alerted in the last 24 hours. The number can be trusted because it uses the worker's own code: `measureAlert` in `packages/alerts` and `incidentsOf` in `packages/core`. A change there changes both sides.

Evaluating one rule every minute over 24 hours takes about 0.2 seconds at 5,000 requests per minute with a 15 minute window, and about 0.8 seconds with a 60 minute one. The list therefore draws a point every 5 minutes, except for uptime, whose results are few. The side menu uses `/alerts/firing`, which only counts.

## Delivery

Messages about a [monthly limit](usage.md#the-monthly-limit) start in `usage_notice` instead of `alert_notice`, and share everything after that.

1. An incident, its `alert_notice` with the facts of that moment, and a row in `delivery` for each receiver are saved in one transaction. Every retry sends the same message
2. `deliver-notifications` picks up what is due every 5 seconds, reserves it for 30 seconds, then sends it
3. If sending fails, it tries again after 10 seconds, then doubles the wait up to 5 minutes, for 30 tries over more than 2 hours. After that it gives up. A destination that refuses the message itself, with HTTP 400, 413, 415 or 422, gets no second try, because the same message would be refused again
4. What one rule says about one project or address reaches a receiver in the order it happened. A newer message waits until the older one arrived or was given up, so the last message somebody has is always true. The same goes for the shares of a monthly limit. Messages of different rules, projects or addresses don't wait for each other

The alerts page says under a rule where a message didn't arrive and why, also when a newer one did arrive. That stays until a day after the incident ended. An email is always tried again, because the person who installed Vittas can correct the sender or the key meanwhile.

A receiver is a webhook, an address, or one person when the message goes to everyone. Each has its own ID and retries. 50 messages are sent at a time, at most 25 of one organization and 5 to one destination. A place that gets free goes to the organization that has the fewest, so destinations that are down or never answer hold nobody else up. Someone who left the organization or turned their emails off gets nothing that is still waiting.

| When the worker stops | Result |
| --- | --- |
| Before or while evaluating | The next run evaluates again, up to 3 hours back |
| Saved but not sent yet | Sent once after it comes back |
| A normal stop (`docker compose stop`, an update) while sending | It waits for the result before stopping, so nothing is sent twice |
| Killed or losing power while waiting for the answer | Sent again with the same ID and content. The destination can use the ID to drop the duplicate |

Tests that start and stop a real worker cover the last three rows, in `apps/worker/src/restart.integration.test.ts`. The first row is in `jobs/evaluate-alerts.integration.test.ts`.

## Message format

Every message has the rule's name, the project, the environment, the value above the limit, when it started, a deploy shortly before it with its environment, and a link to the page to open first. A chat gets that as a few lines of text, and an [email](#the-email) shows much more. An email to everyone also says why the person got it and where to turn it off.

| Destination | What is sent |
| --- | --- |
| `hooks.slack.com` | `{ text }` |
| `discord.com` | `{ content }`, at most 2,000 characters, and nobody is pinged |
| `chat.googleapis.com` | Only `{ text }`, because other fields are rejected. A `<` is followed by an invisible space, so `<users/all>` in the text of an error pings nobody |
| Anywhere else | `AlertWebhookSchema` in `packages/contracts`, with `text` and separate fields for everything the email shows. It lists the first 50 errors, because many receivers refuse a body above 100 kB |
| Email | Plain text and HTML, in the format of the [provider](#email-providers) |

Every webhook has a `webhook-id` header that stays the same across retries. A 2xx within 15 seconds counts as delivered. Redirects are not followed. An email server has the same 15 seconds for the whole conversation.

## The email

It should be possible to tell what broke, and often why, without opening Vittas. So the worker saves what was going on around the incident in the `alert_notice`, and the email shows it.

| Alert | What the email shows below the title |
| --- | --- |
| Response time | The limit, the highest value, how many requests were too slow, a chart with the part above the limit in red, deploys shortly before, the worst routes |
| Failure rate | The same for failed requests, and the three errors behind most of them |
| One new error | The message, route, service, version and environment, how often it happened, the lines of the app's own code, and the deploy it is blamed on |
| Several new errors | The first five with their route, count and line of code, then how many more |
| Uptime | Since when, how many of the latest checks failed, a strip of those checks, deploys shortly before |
| Back to normal, or up again | The same, with how long it lasted |
| [Monthly limit](usage.md#the-monthly-limit) | How much is used and what the month will probably end with |

- `packages/alerts/src/circumstances.ts` collects these facts. The number of affected requests comes from `requests`, because per-minute stats don't know which ones were over the limit. That table has every request too, whatever the [sampling policy](sampling.md) keeps
- The emails are React components in `packages/alerts/src/email/templates`, made with [react-email](stack-notes.md#react-email). `layout.tsx` has the parts that every email is made of, and `theme.ts` the colors of the web app for both themes. A new kind of email uses the same parts
- An email loads nothing from the internet, because Vittas often runs where the reader can't reach it. The logo is a letter, and charts are cells of a table
- The same notice always gives the same email. A retry that differs would be a new email for the [services](#email-providers) that compare them
- To see one, use the test button of a destination. Its example has every part, and its links only go to pages that exist

## Email providers

The person who installed Vittas picks one for the whole installation. The reasons are in [ADR 0026](decisions/0026-send-email-over-http.md), and the request of each service is a function in `packages/alerts/src/email/services.ts`.

| Provider | How a retry stays one email |
| --- | --- |
| Resend | `Idempotency-Key`, which Resend remembers for 24 hours |
| Nightmail | `Idempotency-Key`, which Nightmail remembers for at least 30 days |
| SendGrid, Mailgun, Postmark, SMTP | `Message-ID` is the ID of the delivery, so the mailbox can show it once. SendGrid and Mailgun don't promise to keep it |
| Brevo | Not possible, see the [stack notes](stack-notes.md#email-services) |
| Another HTTP API | `Idempotency-Key`, and `{{id}}` puts the ID of the delivery in the body |

`Idempotency-Key` is a hash of the ID and the body. Resend and Nightmail refuse a key they know with another body, so a new sender or destination has to give a new key. Otherwise a waiting message could not go out after someone corrects a mistake.

When a service refuses, people see the HTTP status and the reason the service gives, such as a domain that is not verified. For a 401 they only see that the key was rejected, because some services repeat the key in their answer.

## Security

- Anyone can sign up, so only an organization owned by the person who installed Vittas can send a webhook into the private network. `outbound` in `packages/runtime` looks up the address, refuses it when it is not public, and connects to the one it looked up. [Uptime checks](uptime.md), self-hosted AI models and the documents of AI assistants use the same function. It asks the name servers itself, also for organizations that may use the private network, see [ADR 0061](decisions/0061-look-names-up-ourselves.md)
- Vittas never shows what a destination answered, only its HTTP status, and doesn't follow redirects
- Members only see the name of a destination, because whoever has the address of a webhook can post to that channel. The list of destinations is only for admins
- Everyone gets an email of their own, so nobody sees the addresses of others
- The password, API key and header values of the email settings are encrypted in the database and never sent back to the page. Leaving one empty only keeps the old one while it goes to the same place: the same provider, the same SMTP server and username, or the same origin of a custom address. Otherwise it could be sent to another server
- A custom address of the email settings can use `http` and point into the private network. Only the person who installed Vittas can set it
- With a username, the connection to an SMTP server is always encrypted and the certificate is checked. An internal server without a sign-in can be used unencrypted

# Alerts

People set rules per project. The worker evaluates them every 30 seconds and sends messages by webhook or email. The reasons for how it delivers are in [ADR 0015](decisions/0015-deliver-alerts-at-least-once.md), and what the installer has to set is in [Installing and operating](operations.md).

## Rules

| Value | Alerts when | Data it needs |
| --- | --- | --- |
| `p95`, called "Response time" | It goes above the limit (ms) | At least 20 requests in the window |
| `errorRate`, called "Failure rate" | It goes above the limit (percent) | At least 20 requests, or at least 5 failures |
| `newError` | At least that many new errors appear | None |
| `down`, called "Uptime" | An address that Vitthas [checks](uptime.md) is down | A check in the last 35 minutes |

- A window is 15, 30 or 60 minutes and moves a minute at a time. Values come from `request_stats_1m`, which counts every request, so they don't change with the [sampling policy](sampling.md)
- A rule for all routes leaves out [health checks](decisions/0021-hide-health-checks-when-reading.md), which would keep the failure rate low while users see errors. A rule for the route of a health check works like any other
- An incident ends when the value stays below the limit for 5 minutes, so a value hovering around the limit gives a single message
- Too little data doesn't mean all is well, so it neither opens nor closes an incident. After 3 hours without data the incident closes quietly, without saying that things are back to normal
- `newError` can't go back to normal. When it ends, another message is only sent if other new errors appeared after the first one
- `down` has no route, limit or window. Every address has its own incidents, so a second one that goes down is not hidden behind the first
- A rule starts watching when it is created, turned on again or given a new condition (`watching_since`). Turning it off or changing its condition ends an open incident right away and drops messages that haven't arrived. If the new condition is still broken, a new message comes with the next evaluation
- Changing only the name or destination doesn't disturb an incident, and a waiting message goes to the new destination right away

## Templates

No rule is on by default, because only people know where a message should go. Instead, the alerts page offers templates in `apps/web/src/features/alerts/templates.ts`. A template fills in the whole form except the destination, and a new rule starts with the destination of the latest one.

| Template | Condition over 15 minutes | For |
| --- | --- | --- |
| New error, recommended | 1 new error or more | Hearing about a bug within a minute of its first request |
| Requests are failing, recommended | Failure rate above 5% | Errors that users are seeing right now |
| Requests are slow, recommended | Response time above 1 second | A wait that people notice |
| App is down, recommended | An address is down | The one problem that an app can't report itself |
| Major outage | Failure rate above 25% | A second, louder destination |
| Many new errors at once | 5 new errors or more | Teams that find a message for each new error too much |

- The failure rate and response time are two of the four golden signals. The [guide of New Relic](https://docs.newrelic.com/docs/more-integrations/terraform/terraform-intro) alerts on both, and also at 5% failures. A message for each new error is an example in the [docs of Sentry](https://docs.sentry.io/product/new-monitors-and-alerts/alerts/best-practices)
- The page lists the templates whose value no rule watches on all routes. A rule that is turned off counts as watching, because someone chose that. **Start from** in the form always has every template
- A rule doesn't remember its template, so changing a template changes no rule
- Low traffic is another golden signal, but has no template. An app that is down sends nothing, and [too little data](#rules) never opens an incident, so `down` is the value that notices it

## The preview has to match what people really get

The rule form says how often the rule would have alerted in the last 24 hours. The number can be trusted because it uses the worker's own code: `measureAlert` in `packages/alerts` and `incidentsOf` in `packages/core`. A change there changes both sides.

Evaluating one rule every minute over 24 hours takes about 0.2 seconds at 5,000 requests per minute with a 15 minute window, and about 0.8 seconds with a 60 minute one. The list therefore draws a point every 5 minutes, and the side menu uses `/alerts/firing`, which only counts.

## Delivery

Messages about a [monthly limit](usage.md#the-monthly-limit) wait in `usage_notice` instead, and take the same way from step 2 on.

1. An incident and its row in `notification_delivery` are saved in one transaction, together with the facts of that moment in `notice`. Every retry sends the same message
2. `deliver-notifications` picks up what is due every 5 seconds, reserves it for 30 seconds, then sends it
3. If sending fails, it tries again after 10 seconds, then doubles the wait up to 30 minutes, for 12 tries over more than 2 hours. After that the rule page says that the message didn't arrive and why
4. A message that things are back to normal always waits until the first message is done

| When the worker stops | Result |
| --- | --- |
| Before or while evaluating | The next run evaluates again, up to 3 hours back |
| Saved but not sent yet | Sent once after it comes back |
| A normal stop (`docker compose stop`, an update) while sending | It waits for the result before stopping, so nothing is sent twice |
| Killed or losing power while waiting for the answer | Sent again with the same ID and content. The destination can use the ID to drop the duplicate |

Tests that start and stop a real worker cover the last three rows, in `apps/worker/src/restart.integration.test.ts`. The first row is in `jobs/alerts.integration.test.ts`.

## Message format

Every channel gets the same message: the rule's name, the value above the limit, when it started, a deploy shortly before it, and a link to the page to open first.

| Destination | What is sent |
| --- | --- |
| `hooks.slack.com` | `{ text }` |
| `discord.com` | `{ content }`, at most 2,000 characters, and nobody is pinged |
| `chat.googleapis.com` | Only `{ text }`. Other fields are rejected |
| Anywhere else | `AlertWebhookSchema` in `packages/contracts`, with `text` and separate fields |
| Email | Plain text and HTML, in the format of the [provider](#email-providers) |

Every webhook has a `webhook-id` header that stays the same across retries. A 2xx within 15 seconds counts as delivered. Redirects are not followed.

## Email providers

The person who installed Vitthas picks one for the whole installation. The reasons are in [ADR 0026](decisions/0026-send-email-over-http.md), and the request of each service is a function in `packages/alerts/src/email/services.ts`.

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

- Any owner or admin can set a destination inside the internal network, because teams that host this themselves often have one there. So Vitthas never shows what the destination answered, only its HTTP status, and doesn't follow redirects
- Members only see the host of a webhook, because whoever has the full address can post to that channel
- The password, API key and header values of the email settings are encrypted in the database and never sent back to the page. Leaving one empty only keeps the old one while it goes to the same place: the same provider, the same SMTP server and username, or the same origin of a custom address. Otherwise it could be sent to another server
- A custom address can use `http` and point into the internal network, as with webhooks. Only the person who installed Vitthas can set it
- With a username, the connection to an SMTP server is always encrypted and the certificate is checked. An internal server without a sign-in can be used unencrypted

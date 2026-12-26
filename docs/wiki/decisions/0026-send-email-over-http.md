# 0026 Send email over HTTP without the libraries of providers

Status: accepted (2026-12-26)

## Context

Alert emails could only go through an SMTP server. Small teams often have an account at a service such as Resend instead, which starts with an API key, and some hosts block the ports of SMTP. The big services should work with only a key, and any other service by filling in its address and headers.

## Decision

- Resend, Nightmail, SendGrid, Mailgun, Postmark and Brevo are built in. Each one is a function that turns our email into one HTTP request, so there is no library to install or update for any of them.
- Any other service works through a custom request: a POST with the address, headers and JSON body that the administrator fills in. The body holds placeholders such as `{{to}}`. They are filled in after the JSON is parsed, so text from an app can't change its structure.
- The form offers a body with the field names most services use. An address and a header are not enough on their own, because services name and nest the same fields differently.
- SMTP stays for everything else, including Gmail, Amazon SES and internal servers.
- All of them are one setting of the installation, `email`, with one provider at a time. SMTP is one of the providers and has no setting of its own anymore.

## Consequences

- An SMTP server that was set up before has to be entered again. The old setting was encrypted and had no provider, and reading both shapes would stay in the code forever.
- Adding a provider is one schema, one request and its fields on the page. The types point to each place.
- When a service changes its API, we have to follow it ourselves.
- The names of the placeholders are saved in the settings of users, so they can't be renamed.
- A custom service that answers 200 for an email it didn't take counts as delivered.
- Services that need a signature on each request can't be used over HTTP. Amazon SES is one of them.

## Alternatives

- **The library of each provider** brings types, but also six dependencies that do one POST each.
- **Only SMTP**, which all of these services also offer, needs no code. But people have to find the server, port and username of their service, and it doesn't work where the ports are blocked.
- **A list of providers with a fallback to the next one** would survive an outage of one service. Alerts are already sent again for two hours, which covers most of them.

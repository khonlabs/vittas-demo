# Operate

The [README](../../README.md) is the guide for people who host Vittas: install, settings, HTTPS, updates, backups and common problems. This page has the details behind it. Change a step there, not here, and run its commands in an empty folder before you merge.

## What an installation is

- `docker-compose.yml` is the whole installation. It names the exact version of the image it needs, and Docker pulls that image from [GitHub Container Registry](https://github.com/khonlabs/vittas-poc/pkgs/container/vittas-poc). Inside a clone of the repository, `docker compose up -d` builds the source code instead. See [ADR 0019](decisions/0019-publish-one-compose-file.md).
- It needs Docker Engine 25 and Docker Compose 2.24.4, or newer.
- The web app is on port 4319 of the machine, next to 4318, the standard port for OpenTelemetry. It is not on 3000, because the backends people trace, Grafana, and hosting panels such as Dokploy often use that port already. Inside the container it is still 3000, and so is `bun run dev`.
- Accounts, projects, telemetry and the secret live in Docker volumes, so an update keeps them. During the [proof of concept](plan.md#stage), a release may still ask people to start over.
- Users keep their own changes in `.env` and `docker-compose.override.yml`. An update touches neither.

## Settings

[.env.example](../../.env.example) is the only list of settings. `bun run docs:check` fails when it differs from the variables in `docker-compose.yml`. Every release has a copy called `env.example`, because GitHub renames files that start with a dot.

`migrate` checks all of them before anything else starts, so `docker compose up -d` ends with an error, and `docker compose logs migrate` names every wrong one. A new setting therefore goes in `packages/runtime/src/env.ts`, `.env.example`, and in `docker-compose.yml` both at its service and at `migrate`.

## Disk

The person who installed Vittas sees at **Server settings > Storage** what takes the space, how far back it goes and what is free, and chooses how many days and how many GB to keep. By default that is 30 days, and at most half of the disk. [How long data is kept](retention.md) has the rules and the size of a request.

Other programs can fill the disk too. With less than 3 GB free, Vittas deletes its oldest days earlier, but never the last 3. With less than 1 GB free, it stores nothing new until there is space, and the Storage page and the logs say so. Free some space then, for example with `docker image prune`, or lower the limit. Nothing has to be restarted. [When the disk gets full](retention.md#when-the-disk-gets-full) has the details.

Docker keeps the last 30 MB of the log of each container. To keep more, set `logging` in `docker-compose.override.yml`.

## Update

`migrate` upgrades the databases before any other service starts. When it fails 6 times in a row, `docker compose up -d` ends with an error, and `docker compose logs migrate` says why. Migrations only go forward. To install a specific version, download the file from its [release](https://github.com/khonlabs/vittas-poc/releases). `docker compose images web` shows the version you run.

The product was called Vitthas up to version 0.11.0, and so are the Compose project, the volumes and the databases of those installations. The new `docker-compose.yml` does not update them. It starts a second, empty installation, which cannot have the ports as long as the old one runs. In a hosting panel, which names the project itself, `migrate` fails to sign in to the old databases instead. To move to Vittas:

1. Update to 0.11.0, the last version with the old name
2. Make a file at **Server settings > Export and import**
3. Stop the old installation with `docker compose -p vitthas down`. Its data stays in its volumes, and the old `docker-compose.yml` starts it again. In a panel, stop the old service and create a new one
4. Start Vittas with the new `docker-compose.yml` and import the file on its first page. If `.env` has `VITTHAS_SECRET`, call it `VITTAS_SECRET`
5. In every app, install the SDK from the **Connect** page and copy its `.env` again, both in the same deploy. The header is now `x-vittas-key`, and the API key stays the same
6. Once everything is there, `docker compose -p vitthas down --volumes` deletes the old data

An installation made before version 0.1.0 used PostgreSQL 18, and PostgreSQL 19 cannot open its data. Delete the old data with `docker compose down --volumes`, then start again. This removes every account, project and trace.

## AI

Everything else works without it. To let AI explain the cause of an issue and answer questions about issues and requests, an owner or admin of the organization opens **Organization settings > AI**, chooses a provider and pastes an API key. Each organization connects its own, and nothing about AI goes in `.env`. The system makes a real call before it saves. [AI explanations](explanations.md) lists what is sent out.

- **Claude Opus 5.6**, the default, works only for accounts that let Anthropic keep data for 30 days. Accounts with zero retention use `claude-opus-5-5` instead.
- **A model you run yourself**: if Ollama runs on the same machine, use the address `http://host.docker.internal:11434/v1`. On Linux, start Ollama with `OLLAMA_HOST=0.0.0.0` and block port 11434 from the internet. Only organizations of the person who installed Vittas can use an address like this.
- Existing explanations and answers stay readable after you disconnect the provider.

## AI assistants

Each person connects their own assistant at **My account > MCP**, which shows the address and the steps, and chooses which of their organizations it can read. The address comes from `PUBLIC_URL`.

- With `https://` in `PUBLIC_URL`, every assistant can connect. Claude, ChatGPT, Grok and Gemini call it from the internet, so a firewall or a VPN in front of it keeps them out.
- Without `PUBLIC_URL`, only assistants on the machine that runs Vittas can connect, at `http://localhost:4319/mcp`.
- With `http://` and another address, it is off, because the standard demands HTTPS.
- After `PUBLIC_URL` changes, everyone connects their assistants again. After `VITTAS_SECRET` changes, they stay connected.

The proxy has to send `/mcp`, `/.well-known` and `/api` to `web` as well. It does when the whole domain goes there.

## HTTPS with another proxy

The README sets up Caddy, and hosting panels. Any other reverse proxy works if it does this:

- Send one domain to `web` on container port 3000, and another to `ingest` on container port 4318
- Pass the original `Host` header through
- Put the address of who called at the end of `X-Forwarded-For`, or replace the header with it. Caddy and Traefik do this by themselves
- Allow request bodies of 16 MB on the domain of `ingest`

Then set `PUBLIC_URL` and `PUBLIC_INGEST_URL`. With `https://` in `PUBLIC_URL`, the session cookie is only sent over HTTPS, so signing in at the plain address stops working, and the page says which address to open.

Docker publishes ports past firewalls such as `ufw`. If the proxy runs on the same machine outside Docker, this `docker-compose.override.yml` keeps both ports off the network.

```yaml
services:
  web:
    ports: !override ["127.0.0.1:4319:3000"]
  ingest:
    ports: !override ["127.0.0.1:4318:4318"]
```

## Accounts

Anyone who can open the web app can create an account, unless `ALLOW_SIGN_UP=false`. What new people see is in [First run](onboarding.md#people-who-sign-up). For an installation that is open to the internet:

- Set up [email](#alerts). Until then nobody confirms their address, and forgotten passwords need you
- Set `PUBLIC_URL`. The link in a password email starts with it
- Sign-up, password emails, sign-in, opening a file to import and test messages accept a few tries a minute from one IP address. That is the address of the connection. With `https://` in `PUBLIC_URL` it is the last one in `X-Forwarded-For`, but only when the connection comes from this machine or a private network, where the proxy is. A proxy with a public address, or a service such as a CDN in front of your proxy, makes everyone behind it share the same few tries
- One account accepts 100 tries to sign in an hour, from all addresses together. Someone who uses them up on purpose keeps its owner from signing in until the hour is over. People who are signed in stay so, and a link for a new password still works
- Close port 4319 once you have a proxy. Docker can hide where a connection really comes from, and then someone who goes around the proxy can make up an address
- One person can send 30 test messages an hour, and 10 to the same address, so nobody can flood a stranger with email
- Only organizations that you own can reach the network behind Vittas with webhooks, [uptime checks](uptime.md#security) and an AI model of their own. Everyone else only reaches public addresses
- One organization can have 200 [uptime checks](uptime.md), and its checks and messages never take all the places of the worker
- Nothing stops one organization from sending a lot of data. A [monthly limit](usage.md) only warns, and the [size limit](#disk) counts for all organizations together, so the oldest data of everyone goes first

An address that someone changes later in **My account** is not confirmed again.

Forgotten password: **Forgot your password?** on the sign-in page sends a link that works once, for 24 hours. Without email or `PUBLIC_URL`, the person who installed Vittas creates the link on the members page of an organization they share. If they forgot their own password, they run this on the machine where the system is installed.

```sh
docker compose exec web bun apps/web/dist/reset-password.js you@example.com
```

## Organizations and members

An owner or admin of an organization opens **Organization settings** in the project menu, adds an email at **Members** and picks a role, then copies the link and sends it to that person. The link starts with the address they have open, so open the page with an IP address or a domain the other person can reach, not `localhost`.

| Role | Can do |
| --- | --- |
| Member | See every project, but not change anything |
| Admin | Also change projects, alerts, API keys and settings, and manage admins and members |
| Owner | Also delete the organization, once it has no projects, and manage other owners |

To move a project to another organization, open **Settings > General** of the project. It takes an owner or admin of both organizations. The apps need no change, because its API keys and data go with it, and people who are only in the old organization lose access. Its alert rules go with it too, and send to everyone in the new organization until someone picks other destinations.

Members could change things in Vittas 0.5.0 and older. After an update they can only look, until an owner makes them an admin on the same page.

## Alerts

Webhooks work right away. An admin adds a Slack, Discord or Google Chat URL as a destination at **Organization settings > Notifications**, or while creating a rule. Every rule of the organization can then send there. Messages link back to the system once `PUBLIC_URL` is set.

With email set up, new people confirm their address, and a rule can also send to everyone in the organization. Each person can turn these emails off for themselves in **My account**. An organization with many people sends one email for each of them, so check the limits of your email service.

For email, the person who installed Vittas first picks a provider at **Server settings > Email**, in the account menu. **Send a test** sends an email to them, also before saving.

- **Resend, Nightmail, SendGrid, Mailgun, Postmark or Brevo**: an API key, and a sender that is verified there. Mailgun also needs the domain and its region.
- **SMTP server**: Gmail, Amazon SES or a server of your own.
- **Another HTTP API**: any service that takes one POST request with JSON for each email.

An SMTP server:

- Port 465 encrypts from the start. Other ports switch to encryption after connecting (STARTTLS). Most providers use 587.
- Gmail needs two-step verification and an app password.
- Many cloud providers block outgoing port 25.

Another HTTP API needs the address and the headers, such as `Authorization` with the value `Bearer your-api-key`. The body starts with the field names that most services use. Change them to what yours expects. For MailerSend, the address is `https://api.mailersend.com/v1/email` and the body is this.

```json
{
  "from": { "email": "{{from}}" },
  "to": [{ "email": "{{to}}" }],
  "subject": "{{subject}}",
  "text": "{{text}}",
  "html": "{{html}}"
}
```

`{{id}}` is also there. It stays the same when Vittas sends an email again. Every request also has an `Idempotency-Key` header, so a service that knows it sends the email once.

A webhook receiver of your own gets this request.

```http
POST /hook
content-type: application/json
webhook-id: 01a2ae5b-ad4d-71a5-b06e-6f2da6919a08

{
  "text": "Slow product page: Response time above 300 ms\n...",
  "url": "https://vittas.example.com/requests?project=shop&measure=p95",
  "event": "firing",
  "test": false,
  "project": { "slug": "shop", "name": "Shop" },
  "rule": {
    "name": "Slow product page",
    "route": null,
    "condition": { "metric": "p95", "threshold": 300, "windowMinutes": 15, "environment": null, "routeId": null }
  },
  "incident": { "start": 1798221480000, "end": null, "peak": 605 },
  "deploys": [{ "service": "orders-api", "version": "v2.14.0", "ts": 1798221000000 }],
  "errors": []
}
```

Answer with a 2xx status within 15 seconds. Otherwise the system sends it again with the same `webhook-id`, so remember the ids you have handled. Only 400, 413, 415 and 422 end it at once, because they say that the message itself is wrong. Don't answer with one of them while your service is just not ready. The `slug` and `name` of a project change when an admin changes them. `event` is `recovered` when the value is back to normal. A rule about new issues sends `newIssues`, with `issues` and their `total` in place of `incident`, `deploys` and `errors`. `test` is `true` when the request comes from the test button.

An admin of an organization sets a monthly limit at **Organization settings > Usage**, for all projects together. Its messages use the same channels, and the JSON has `"event": "usage"` with `organization`, `month`, `percent`, `usedBytes`, `limitBytes` and `estimatedBytes`. Vittas keeps receiving data above the limit. To store less, keep fewer normal requests in the settings of a project, or [fewer days](#disk).

## Backups

The [export](export-and-import.md) in the README has everything, but someone has to press the button. For a backup every night, let the machine run this script. It dumps PostgreSQL, which has everything that people entered or that Vittas concluded. Save it as `backup.sh` next to `docker-compose.yml`. On Windows, use WSL.

```sh
#!/bin/sh
# It ends at the first command that fails, and the last good backup stays as it was
set -eu
umask 077
cd "$(dirname "$0")"

docker compose exec -T postgres pg_dump -U vittas vittas > vittas.sql.new
tail -n 5 vittas.sql.new | grep -q 'PostgreSQL database dump complete'
docker compose exec -T web sh -c 'echo "${VITTAS_SECRET:-$(cat /data/secret)}"' > vittas.secret.new
grep -qE '.{32}' vittas.secret.new

mv vittas.sql.new vittas.sql
mv vittas.secret.new vittas.secret
```

This line of `crontab -e` runs it every night at 3:30. Use the path of your own folder.

```
30 3 * * * sh /home/you/vittas/backup.sh
```

- Copy `vittas.sql` and `vittas.secret` to another machine, together with your `.env` and `docker-compose.override.yml` if you have them. Whoever has the first two can read every setting, and the passwords and API keys in them
- Look at the dates of the two files now and then. They stay at the last night that worked
- The dump works while the system runs. The secret encrypts passwords and API keys inside it. Without the same secret, everyone signs in again, and email and AI must be set up again

### Restore

Put these files in a folder on the new machine, with the `docker-compose.yml` of [the same release or a newer one](https://github.com/khonlabs/vittas-poc/releases), and run this there. **It replaces every account, project and setting of a Vittas that is already on that machine.** If one of the commands fails, the rest don't run, and `docker compose up -d` starts what was there before.

```sh
tail -n 5 vittas.sql | grep -q 'PostgreSQL database dump complete' &&
docker compose down &&
docker compose up -d --wait postgres &&
docker compose exec -T postgres dropdb -U vittas --if-exists restored &&
docker compose exec -T postgres createdb -U vittas restored &&
docker compose exec -T postgres psql -q -U vittas -v ON_ERROR_STOP=1 restored < vittas.sql > /dev/null &&
docker compose exec -T postgres dropdb -U vittas vittas &&
docker compose exec -T postgres psql -q -U vittas postgres -c 'ALTER DATABASE restored RENAME TO vittas' &&
printf "\nVITTAS_SECRET='%s'\n" "$(cat vittas.secret)" >> .env &&
docker compose up -d
```

PostgreSQL starts alone, because the other services would create their tables first. When its volume is lost, telemetry stays as long as nobody creates an account, so restore the backup before anyone signs up.

Telemetry lives in the `vittas_clickhouse` volume, and this backup leaves it out because it expires. On a new machine, old issues open without their traces, and the usage pages start to count again. On the same machine everything is still there.

## Troubleshooting

The README has the problems of a first installation. These come up later. `docker compose logs web ingest worker` prints one JSON object per event.

- A red bar says that something has not been checked: a job of the worker has not ended well for more than 3 minutes. The person who installed Vittas also reads the last error there. When it says nothing at all has been checked, the worker is down. One that hangs ends by itself, and Docker starts it again.
- `/api/health` answers 503: `failing` names what is wrong. `postgres` and `clickhouse` didn't answer a real query within 5 seconds, `disk` has less than [1 GB free](#disk), and `worker` is late with a job. `/api/live` only says that the web app runs. Docker asks that one, because a hosting panel takes an unhealthy web app away, and with it the page that says what is wrong.
- An alert does not arrive: the alerts page shows the reason under the destinations of the rule. If it says that there is not enough data, the value is above the limit, but on so few requests that it may be chance. See [Alerts](alerts.md#levels-wait-until-vittas-is-sure). A destination or mail server on the same machine needs `host.docker.internal` instead of `localhost`.
- Everything that leaves the server fails, and the server only gets out through an HTTP proxy: Vittas looks up names itself and connects to the address it found, so the proxy only hears an IP address. Let `web` and `worker` out directly. See [ADR 0061](decisions/0061-look-names-up-ourselves.md).
- An uptime check or a webhook says that a name leads nowhere, but it opens on the server: Vittas asks the name servers of its container, and knows no names that only the machine has. Give it to the containers with `extra_hosts` in `docker-compose.override.yml`, or use the IP address.
- `ingest` warns that it cannot write to ClickHouse: the data is still in memory and will be written when ClickHouse returns. Do not restart `ingest` in the meantime.
- `ingest` warns that it is full: ClickHouse was down for long or cannot keep up. Apps get a 503 and retry by themselves. `projectId` in the line is the project that was refused, and `heldBytesOfProject` is how much of the memory it has. If this happens often while the database is healthy, raise `INGEST_MEMORY_MB`.
- An AI assistant can't connect: open `https://your-domain/.well-known/oauth-protected-resource/mcp` from outside of your network. It has to answer with JSON whose `resource` is exactly the address you entered. A login page of the proxy, such as Cloudflare Access, also keeps assistants out.
- An AI explanation or answer stays at reading the evidence: check `docker compose logs worker`. A model on a CPU takes minutes for each, and the limit is 10 minutes.

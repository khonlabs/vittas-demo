# Vittas

Find out why your backend broke. Vittas receives traces, logs and metrics over OpenTelemetry and shows which step of your framework took the time, which errors keep coming back, and which deploy made things worse. You host it yourself, so your data stays on your machine.

![The overview says that POST /orders fails 18% of requests and GET /orders is 5.9 times slower since the last deploy. Below it are the number of requests, how many failed, how long they took and how much data was sent, then the issues that need attention](docs/images/overview.png)

- **Every step has a name from your code**: middleware, guards, pipes, handlers, services, queries and calls to other services
- **Logs are next to the request that wrote them**, and searchable on their own. Metrics show memory, processor use, database connections and any number that your app counts, and lead to the requests behind them
- **Problems are found for you** and tied to the deploy that started them: new errors, slower routes, repeated queries
- **Share what you found** as a link, as Markdown for an issue tracker, or as a public link that opens without an account
- **Alerts** go to Slack, Discord, Google Chat, your own webhook, or everyone in the team by email
- **AI can explain an issue and answer questions** about it or about any request, if you connect a provider or your own model. Every claim links to its evidence
- **Claude, ChatGPT and other assistants** can read your traces, logs, metrics and issues after you sign in and allow it. They can't change anything

> **Vittas is a proof of concept (POC).** We are still trying ideas, so any part of it can change, be rebuilt or go away in the next version, without backward compatibility. The [plan](docs/wiki/plan.md) lists what works today and what is left.

## Install

You need [Docker](https://docs.docker.com/get-docker/) 25 or later, with Compose 2.24.4 or later, on Linux, macOS or Windows. Intel and ARM both work. There is nothing to clone or build. The images take about 1.6 GB of disk. The machine needs at least 2 GB of memory, because Vittas uses about 300 MB while it is idle and up to 1.3 GB while apps send a lot.

```sh
mkdir vittas
cd vittas
curl -fLO https://github.com/khonlabs/vittas-poc/releases/latest/download/docker-compose.yml
docker compose up -d
```

In Windows PowerShell, write `curl.exe` instead of `curl`.

Open <http://localhost:4319>. On a server, use its address instead of `localhost`.

1. **Create your account right away, then an organization.** The first person to sign up manages the settings of the whole installation.
2. **Name a project**, or press **Try the sample data** to look around first. The sample is a shop with a deploy that went wrong.
3. **Connect your app** with the steps on the page.

## Connect your app

The page writes the code for you, with the address and API key already filled in.

![The connect page with the frameworks to choose from, grouped by language, and the .env file for the app](docs/images/connect.png)

| Your app | What you do |
| --- | --- |
| Elysia 1 | Install the SDK and add `.use(vittas())` before your first route |
| NestJS 11 or 12 | Install the SDK and add `VittasModule.forRoot()` to your root module |
| Hono 4 or 5 | Install the SDK and make your app with `vittas(new Hono())` |
| Express 4.17 or 5 | Install the SDK and make your app with `vittas(express())` |
| Fastify 5 | Install the SDK and make your app with `vittas(fastify())` |
| Koa 2.13 or 3 | Install the SDK and make your app with `vittas(new Koa())` |
| Next.js 15 or 16 | Install the SDK and export `vittas()` from `instrumentation.ts` |
| TanStack Start 1.169 or later | Install the SDK and export `vittas(handler)` from `src/server.ts` |
| Gin 1.11 | Install the [SDK for Go](sdks/go/README.md) and add `vittasgin.Use(r)` before your first route |
| chi 5.2, Echo 5.2, Fiber 3.6 | Install the [SDK for Go](sdks/go/README.md) and make your app with its `NewRouter()` or `New()` |
| Gorilla Mux 1.8 | Install the [SDK for Go](sdks/go/README.md) and give your router to the server with `vittasmux.Handler(r)` |
| Go's `net/http` without a framework | Install the [SDK for Go](sdks/go/README.md) and give `vittashttp.Handler(mux)` to your server |
| FastAPI 0.115 | Install the [SDK for Python](sdks/python/README.md) and make your app with `vittas(FastAPI())` |
| Django 5.2, also with REST Framework or Ninja | Install the [SDK for Python](sdks/python/README.md) and add `vittas.django` to `INSTALLED_APPS` |
| Flask 3.0 | Install the [SDK for Python](sdks/python/README.md) and make your app with `vittas(Flask(__name__))` |
| Spring Boot 3.5 or 4 | Add the [starter](sdks/java/README.md) to your build. No code changes |
| Laravel 12 or 13 | Install the [package](sdks/php/README.md) with Composer. No code changes |
| ASP.NET Core on .NET 10 or 11 | Install the [package](sdks/dotnet/README.md) from your Vittas and add `builder.Services.AddVittas()` |
| Other frameworks for Node.js, such as hapi | Install OpenTelemetry and start your app with one more flag. No code changes |
| Anything else | Point its OpenTelemetry SDK at the address on the page, with your key in the `x-vittas-key` header |

Newer versions with the same first number work too.

Call your API once, and the page opens your first trace.

![A trace of a failed request in the Advanced view, with every middleware, guard, pipe and service on a timeline, the line of code that threw the error and what it wrote to the log](docs/images/trace.png)

If your app runs in Docker on the same machine, `localhost` means its own container. Use `host.docker.internal` in the address, and on Linux also add `extra_hosts: ["host.docker.internal:host-gateway"]` to your app's service.

### Show the commit of a deploy

Vittas notices new versions by itself. To also see the commit, the author and the changed files, let your CI report each deploy. The **Connect** page has the command to copy, and only `service` and `version` are required:

```sh
curl https://ingest.example.com/v1/deploys -H "x-vittas-key: $VITTAS_API_KEY" \
  -H "content-type: application/json" -d '{"service":"my-api","version":"a1b2c3d"}'
```

The version has to be the one your app sends as `service.version`. A service that runs in several environments also needs `environment`.

## Connect an AI assistant

Open **My account > MCP**, copy the address into Claude, ChatGPT, Grok, Gemini, Claude Code, Codex or any other app that supports MCP, then sign in, choose which of your organizations it can read, and allow it. You can change that or disconnect it at any time.

Assistants on the web need [your own domain with HTTPS](#use-your-own-domain-with-https). Assistants on the machine that runs Vittas, such as Claude Code, work right away.

## Change a setting

Everything works without settings. [.env.example](.env.example) lists all of them with their defaults, such as ports. Put the ones you need in a file called `.env` next to `docker-compose.yml`, then run `docker compose up -d` again.

```sh
WEB_PORT=8080
TZ=Asia/Bangkok
```

Do not edit `docker-compose.yml`, because an update replaces it. AI, email, alerts and members are set up in the web app. See [Operate](docs/wiki/operations.md).

### Who can create an account

Anyone who can open the web app can sign up. They only see the organizations they create or are invited to, never yours. To let in only people with an invite link, set this in `.env`.

```sh
ALLOW_SIGN_UP=false
```

If your installation is open to the internet, also set up email at **Server settings > Email**. New people then confirm their address with a code, and anyone can reset a forgotten password by themselves.

### How long data is kept

Requests, traces, errors and logs stay for 30 days and metrics for 90, and together they take at most half of the disk. Above that, or when something else leaves less than 3 GB of the disk free, the oldest days are deleted first. A million requests a day with all of their traces take about 14 GB. **Server settings > Storage** shows what is used and changes all of it.

## Use your own domain with HTTPS

Point two domain names at your server: one for the web app, and one that your apps send their data to. Here they are `vittas.example.com` and `ingest.example.com`.

### On a server of your own

Open ports 80 and 443, then put the domains in `.env`, without a slash at the end.

```sh
PUBLIC_URL=https://vittas.example.com
PUBLIC_INGEST_URL=https://ingest.example.com
```

Save this as `docker-compose.override.yml` in the same folder. It adds [Caddy](https://caddyserver.com), which gets and renews the certificates. There is nothing to change in it.

```yaml
services:
  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    ports: ["80:80", "443:443"]
    environment:
      PUBLIC_URL: ${PUBLIC_URL:?Set it in .env}
      PUBLIC_INGEST_URL: ${PUBLIC_INGEST_URL:?Set it in .env}
    volumes: ["caddy:/data"]
    configs: [{ source: caddy, target: /etc/caddy/Caddyfile }]
  # Close the ports without HTTPS, so Caddy is the only way in
  web:
    ports: !reset []
  ingest:
    ports: !reset []

configs:
  caddy:
    content: |
      {$$PUBLIC_URL} {
        reverse_proxy web:3000
      }
      {$$PUBLIC_INGEST_URL} {
        reverse_proxy ingest:4318
      }

volumes:
  caddy:
```

Run `docker compose up -d` and open `https://vittas.example.com`. To use Nginx or another proxy you already have, see [HTTPS with another proxy](docs/wiki/operations.md#https-with-another-proxy).

### On Dokploy, Coolify or another panel

The panel already has a proxy, so you only tell it where to send each domain.

1. Create a Docker Compose service and paste the [docker-compose.yml of the latest release](https://github.com/khonlabs/vittas-poc/releases/latest/download/docker-compose.yml).
2. Add `PUBLIC_URL` and `PUBLIC_INGEST_URL` to its environment variables, as above.
3. Add both domains with HTTPS. In Coolify, the container port goes at the end of the domain, such as `https://vittas.example.com:3000`.

   | Domain | Service | Container port |
   | --- | --- | --- |
   | `vittas.example.com` | `web` | `3000` |
   | `ingest.example.com` | `ingest` | `4318` |

4. Deploy, then open your domain and create your account right away. Decide [who else can](#who-can-create-an-account).

The web app also listens on port 4319 of the server, and the receiver on 4318. To make the domains the only way in, delete the two `ports:` lines before you deploy. To update, paste the file of the new release over the old one.

If the panel deploys from this repository instead of a pasted file, it runs the image tagged `latest`, and a new deploy does not download it again by itself. In Dokploy, turn on **Pull latest images on deploy** in the settings of the service.

## Update

Read what changed in the [releases](https://github.com/khonlabs/vittas-poc/releases) first. While Vittas is a proof of concept, a new version may ask you to start over with empty data or to install a newer SDK in your apps.

Then run the same two commands again in the same folder. Unless the release says otherwise, your accounts, projects and traces stay.

```sh
curl -fLO https://github.com/khonlabs/vittas-poc/releases/latest/download/docker-compose.yml
docker compose up -d
```

Apps that are connected keep the SDK version they have. To move an app to a newer SDK, run the install command on the **Connect** page again.

An update cannot be undone, so [export everything](#export-and-import) first if you may want to go back.

## Export and import

Take everything with you when you stop using Vittas for a while, or move it to another machine.

1. Open **Server settings > Export and import** in the account menu, choose a password and press **Export**. You get one encrypted file with accounts, projects, settings, issues, uptime checks, alert rules, traces, logs and metrics
2. Remove Vittas if you like, see below
3. Later, [install it](#install) again, in the same or a newer version, and choose **Import an export** on the first page. Everyone signs in with their old password, and apps that still have their API key go on sending

The file also goes into an installation that is already in use. Nothing that is there changes. Keep the password, because nobody can open the file without it. [Export and import](docs/wiki/export-and-import.md) has the details.

Someone who only manages an organization can do the same for it at **Organization settings > Export and import**, or for one project at **Settings > Export** of the project. That file has no people in it, and goes into any organization that they manage.

For a backup that runs every night, use a [script](docs/wiki/operations.md#backups).

## Remove

`docker compose down` stops the system and keeps your data. `docker compose down --volumes` also deletes every account, project and trace.

## When something is wrong

Start with `docker compose ps -a`. Every service must be up, except `migrate`, which ends with `Exited (0)`. Then read `docker compose logs`.

| What you see | What to do |
| --- | --- |
| `port is already allocated` or `address already in use` | Another program uses that port. Set `WEB_PORT` or `INGEST_PORT` in `.env` to a free one |
| `service "migrate" didn't complete successfully` | `docker compose logs migrate` says why at its end, such as a wrong value in `.env`. Correct it and run `docker compose up -d` again |
| `web`, `ingest` and `worker` stay at `Created` | The machine was turned off while `migrate` still ran. Run `docker compose up -d` again |
| The image cannot be pulled | The network must reach both `ghcr.io` and `docker.io` |
| `clickhouse` keeps restarting | Its processor must support [x86-64-v3 or ARMv8.2](https://hub.docker.com/_/clickhouse). Most computers since 2015 do, but a Raspberry Pi 4 does not. In a virtual machine, set the CPU type to `host` |
| The app runs but no trace arrives | Copy the address and key from the **Connect** page again. A 401 means that the key is wrong or revoked |
| Traces arrive, but no logs or metrics | The app needs version 0.5.0 of the SDK or newer. Run the install command on the **Connect** page again |
| Signing in fails behind a proxy | `PUBLIC_URL` must be exactly the address in your browser, with `https://` |
| A red bar says since when something has not been checked | The `worker` is down or can't do its work. `docker compose logs worker` says why, and `docker compose up -d` starts it again |
| You forgot your password | Press **Forgot your password?** when you sign in. Without email or `PUBLIC_URL`, run `docker compose exec web bun apps/web/dist/reset-password.js you@example.com` and open the link it prints |

To watch Vittas with another monitor, let it call `/api/health` of the web app. It answers 200 while both databases work, the disk has space and nothing is late in the background, and otherwise 503 with the part that fails, such as `{"failing":["worker"]}`. `/health` of the receiver says whether apps can send. Inside of Vittas, a red bar on every page says the same.

[Operate](docs/wiki/operations.md#troubleshooting) has more. If you are still stuck, [open an issue](https://github.com/khonlabs/vittas-poc/issues) with the output of `docker compose logs`.

## Develop

You need [Bun](https://bun.com) 1.5 and Docker.

```sh
bun install
bun run dev     # http://localhost:3000
bun run seed    # in another terminal, after creating the first account and organization: adds 3 sample projects
```

Inside a clone, `docker compose up -d` builds the image from your code instead of pulling it. Read [AGENTS.md](AGENTS.md) for commands and coding principles, the [wiki](docs/wiki/index.md) for everything the project knows, and the [design documents](docs/design/README.md) for UML, the ER diagram and the architecture.

## License

[MIT](LICENSE)

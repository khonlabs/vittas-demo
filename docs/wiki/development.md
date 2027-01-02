# Local development

You need Bun 1.5 and Docker. Only the SDKs for Go, Python, Java, PHP and .NET need more, see [below](#the-sdks-for-other-languages).

```sh
bun install
bun run dev     # http://localhost:3000, and the OTLP receiver on port 4318
bun run seed    # in another terminal, after creating the first account and organization: 3 sample systems in it
```

`bun run seed --live` keeps sending data, for pages that need to show data coming in. The simulated data has problems on purpose, such as an N+1 after a deploy and a new error, with the logs and metrics that such an app would send. See `packages/simulator/src/scenarios`.

`bun run infra` also starts a Redis, only for the tests of the SDK with BullMQ. Vittas itself does not use it.

The databases of `bun run dev` are called `vittas-dev`, apart from a system installed with `docker-compose.yml`. Start over with `docker compose -p vittas-dev down --volumes`.

## Tests

| Kind | Where | Use it for |
| --- | --- | --- |
| Unit | `*.test.ts` next to the code | Logic without I/O, mostly `packages/core` |
| Integration | `*.integration.test.ts` | Queries, migrations and the API. Each file gets its own databases from `createTestDatabases()`, so files can run at the same time. Creating and migrating them takes under a second, but can go over the 5 seconds that Bun allows a hook when the disk is slow, so the script allows 30 |
| Real app with the SDK | `packages/sdk*/tests` | `launchTracedApp()` runs an app as its own process on Bun or Node.js and returns the steps it sent |
| Go, Python, Java, PHP and .NET | `sdks/go`, `sdks/python/tests`, `sdks/java/tests`, `sdks/php/tests`, `sdks/dotnet/tests` | `bun run test:go`, `bun run test:python`, `bun run test:java`, `bun run test:php` and `bun run test:dotnet`. Real apps too, with a receiver inside the test that keeps what they send |
| Whole system | `tests/e2e` | The first install, with the real Docker images and a real browser. It needs Go, uv, Java 21 with Maven, PHP 8.3 with Composer and .NET 10, because it installs those SDKs as well |
| Recovery | `scripts/recovery` | What happens after a power cut, on a full disk and with wrong settings, and whether the backup in [Operate](operations.md#backups) comes back by doing exactly what the page says. Each disk is made of a file, so it needs Linux and root: `sudo env "PATH=$PATH" bun run test:recovery` |

`bun run load-test` runs the real receiver with temporary databases, and proves that the numbers don't change with sampling and that memory has a ceiling. The latest results are in [Tail-based sampling](sampling.md). Run it again when you change `apps/ingest`.

`bun run eval:fingerprint` measures how accurate error grouping is. [Error grouping](error-grouping.md) explains how to add samples. `bun run eval:learned` measures what Vittas learns from messages that differ in a word. `bun run eval:regressions` measures how well routes that got worse after a deploy are found. It takes about ten minutes and needs `bun run infra`. `bun run eval:blame` measures how often an error names a deploy that did not bring it. Run it whenever you change `blame.ts` or `suspect-deploy.ts`. `bun run eval:explanations` measures that AI explanations don't make things up. [AI explanations](explanations.md) explains how to ask a model again.

The experiments of chapter 4 are in `evaluation`. They take 16 to 45 minutes each on an idle machine. [Evaluation](evaluation.md) says when to run which.

## The SDKs for other languages

Everything else works without these tools. Without a built jar the receiver has no SDK for Java, and without a built package none for .NET. The build says so.

| | Go | Python | Java | PHP | .NET |
| --- | --- | --- | --- | --- | --- |
| You need | Go 1.26 or later, a C compiler for its race detector, and [golangci-lint](https://golangci-lint.run) 2 | [uv](https://docs.astral.sh/uv/), which also gets Python | Java 21 or later and Maven 3.9. The SDK itself runs on Java 17, but its formatter does not | PHP 8.3 or later with `curl`, `pdo_sqlite`, `pdo_mysql` and `pcntl`, and Composer 2. The SDK itself runs on PHP 8.2. Run `composer install --working-dir=sdks/php` first | .NET 10 and 11, and Java 11 or later, which runs the program that checks [the models](sdk-dotnet.md#what-is-proven-and-what-is-tested) |
| Servers for the tests | `bun run infra` for PostgreSQL and Redis | The same | Redis from `bun run infra`, and RabbitMQ with `docker run -d -p 5672:5672 rabbitmq:4-alpine`. Without them those tests are skipped, except in CI | None. The tests start `redis-server` and PHP-FPM when they are installed. Those about services need the extension `opentelemetry` in the folder for extensions, but not turned on. Without these three, a few tests are skipped, except in CI | PostgreSQL, MySQL, SQL Server, MongoDB, Redis and RabbitMQ on their usual ports, with the passwords in `tests/Harness/Databases.cs`. The job `dotnet` in `ci.yml` starts them all. Without one its tests are skipped, except in CI |
| All checks | `bun run test:go`, which also runs `go vet` and the linter | `bun run test:python`, which also runs ruff and mypy | `bun run test:java` | `bun run test:php`, which also runs Pint and PHPStan | `bun run test:dotnet`, which checks the models first. The build fails on a warning of the analyzers of .NET |
| Format | `gofmt` | `uv run ruff format` in `sdks/python` | `mvn -f sdks/java spotless:apply` | `sdks/php/vendor/bin/pint` | `dotnet format whitespace sdks/dotnet/src` |
| With another version of a framework | `go get -modfile=/tmp/newer.mod -u ./... && go test -modfile=/tmp/newer.mod ./...` in the folder of the module, after `cp go.mod /tmp/newer.mod` and the same for `go.sum` | `bun run test:python --oldest`, which takes the lowest versions in `pyproject.toml`. For newer ones, `uv lock --upgrade` in `sdks/python` | `bun run test:java -Dspring-boot.version=4.2.1 -Drabbitmq=rabbitmq`, where the second is the name of the starter since 4.2. `-Dserver=jetty` changes the server | In a copy of the folder, `composer config policy.advisories.block false`, because old versions have known holes, and then `composer update --with laravel/framework:12.0.0 --with symfony/console:~7.3.0` | The tests always run with .NET 10 and 11 |

To install the SDK for Java from your own receiver, build it before the receiver:

```sh
mvn -f sdks/java -pl starter -Dmaven.test.skip=true package
bun run --cwd apps/ingest sdk
```

Go, Maven and Composer never download a version twice. An app that already has 0.11.0 keeps that file, although you changed the SDK. Remove it first, with `go clean -modcache`, which empties the whole cache, by deleting `~/.m2/repository/io/github/khonlabs`, or with `composer clear-cache` and then `composer.lock` and `vendor/vittas` of the app.

## Changing a schema

- PostgreSQL: edit `packages/postgres/src/schema`, then `bun run db:generate`. If it asks whether something was renamed or created and there is no prompt to answer, see [stack notes](stack-notes.md)
- ClickHouse: add the next SQL file in `packages/clickhouse/migrations`, then `bun run migrate` and `bun run ch:generate`
- Update the [ER diagram](../design/er-diagram.md) to match, then run `bun run docs:check`
- Never edit, rename or remove a migration that is on `main`, because [exports](export-and-import.md#old-files-in-a-newer-version) name the ones that made them
- A migration may drop old data during the [proof of concept](plan.md#stage), so choose the schema that fits best now

## Release a version

Publishing is public and cannot be taken back, so ask the owner of the project first.

1. Run `bun run sdk:keep`, which needs Java 21, Maven and .NET 10. If it adds files to `packages/sdk/published`, merge them into `main`. The workflow stops when they are missing
2. Run `bun run export:keep`, which needs `bun run infra`. If it adds a file to `apps/web/src/server/transfer/fixtures`, merge it too. The workflow checks this as well
3. Push a tag on `main`

   ```sh
   git tag v1.2.3
   git push origin v1.2.3
   ```

`.github/workflows/release.yml` repeats the CI checks, publishes the image to `ghcr.io`, installs it on Intel and ARM, and creates the release with its `docker-compose.yml` and `env.example`. A tag with a suffix, such as `v0.2.0-rc.1`, becomes a pre-release and does not reach people who install the latest version. The reasons are in [ADR 0019](decisions/0019-publish-one-compose-file.md).

Some installations deploy `docker-compose.yml` straight from `main`, with the last published image. When a change to that file needs a new image, publish a version right after merging it.

If the install job cannot pull the image, the package is still private. An owner of the organization makes it public in the package settings on GitHub, then re-runs that job.

# 0043 Rename to Vittas at once

Status: accepted (2026-12-27)

## Context

The project owner changed the name of the product from Vitthas to Vittas. The old name was not only on the screen. Installations have it in the names of their databases and volumes and in `VITTHAS_SECRET`. Apps have it in the packages of the SDK and in the header with their API key, `x-vitthas-key`.

## Decision

- Everything has the new name from one version to the next: the web app, the docs, the packages of every SDK, the header, the settings and the databases. The receiver knows only the new header, and nothing looks for the old names. This is what the [proof of concept](../plan.md#stage) asks for.
- Data moves with [an export](0040-an-export-names-its-migrations.md) from the last version with the old name. An export has no names of databases in it, so it needs nothing for the rename.
- Four things keep the old name:
  - The published files of the SDK. Apps lock them by their checksum, see [ADR 0020](0020-keep-every-sdk-file.md)
  - The text `vitthas/seal/v1` in `createSealer`. It is part of the key that encrypts settings, and nobody sees it. With another text, passwords and API keys in an export could not be read
  - The address of the repository, `khonlabs/vitthas-demo`, which is also in the name of the image and of the Go modules. It changes when the repository itself is renamed
  - `docs/sources` and the [log](../log.md), which say what was true on their day

## Consequences

- Pasting the new `docker-compose.yml` over an old installation stops it. PostgreSQL has no user `vittas`, so `migrate` fails and the other services wait for it. Nothing is lost, and the old file starts it again. [Operate](../operations.md#update) has the steps.
- An app with an older SDK gets a 401 until it has the new SDK and the new header, both in the same deploy. An older SDK does not find its key in the new header. The app itself keeps working.
- An app that has an older SDK in its lockfile can still be built, because the receiver keeps those files.

## Alternatives not chosen

- **Accept both headers and read both settings.** Apps would go on without a change, but the old name would stay in the code for as long as nobody dares to remove it.
- **Rename the databases when `migrate` runs.** It would have to sign in with the old user first, and the views of ClickHouse keep the old name of the database inside, so each one has to be made again. That is code which runs once and stays forever.
- **Keep the old name where nobody sees it**, such as in the databases. An update would need no export, but whoever opens the database or the code finds two names and has to learn why.

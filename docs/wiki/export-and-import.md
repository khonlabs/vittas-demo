# Export and import

Everything in an installation as one file. It is for people who stop using Vittas for a while and may delete it, and for moving to another machine. The person who installed Vittas does both at **Server settings > Export and import**. On a new installation, the first page has a link to import before there is any account.

## The file

`vittas-2026-12-27.tar.age` is a tar file, encrypted with a password in the format of [age](https://age-encryption.org). It opens without Vittas:

```sh
age -d vittas-2026-12-27.tar.age | tar x
zstd -d postgres/project/00001.jsonl.zst -c
```

| Entry | Has |
| --- | --- |
| `manifest.json` | When it was made, by which migrations, the `VITTAS_SECRET` that encrypted its settings, and what is inside. Always first, so the page can show it from the first 512 KB |
| `postgres/<table>/00001.jsonl.zst` | Rows as JSON lines, as PostgreSQL writes them |
| `clickhouse/<project ID>/<table>/00001.jsonl.zst` | Telemetry of one project, in parts of 16 MB before compression |

The password is required, because the file has the secret and with it every API key of an email or AI service. Nobody can open the file without it.

| In the file | Left out, and why |
| --- | --- |
| Accounts with their passwords, organizations, members, projects, API keys, settings, deploys, issues, explanations, uptime checks with their results, alert rules, destinations, incidents, the monthly limit | Sessions, open invitations, links for a new password and public links. They are signed with the secret, and a new installation has another one |
| Every table of ClickHouse, unless telemetry is turned off for the export | AI assistants and their access. They are connected to the address of one installation |
| | What the jobs of the worker remember about themselves |

`apps/web/src/server/transfer/tables.ts` is the list for PostgreSQL. A new table does not compile until it is in there.

## Old files in a newer version

A file names the migrations that made its tables, so there is no version number to raise. The reasons are in [ADR 0040](decisions/0040-an-export-names-its-migrations.md).

```mermaid
flowchart LR
  File[File] --> Old[Empty databases, with only the migrations the file names]
  Old --> New[The same databases, after the newer migrations]
  New --> Adapt[Rows changed to fit this installation]
  Adapt --> Here[The real databases]
```

1. `createScratch` makes `vittas_import` in PostgreSQL and in ClickHouse, on the same servers
2. The rows go into tables that are exactly like the ones they came from
3. The newer migrations run, the same ones that update an installation
4. `adapt.ts` changes what depends on the installation, see below
5. `moveIn` attaches the telemetry, then writes the rows of PostgreSQL in one transaction. The import is done when that ends, and anything before it can be undone

If anything fails, `vittas_import` and the telemetry that was already attached are deleted, and the installation is as it was. After a crash, `web` does that when it starts. It finds the telemetry with `projects_to_come` in `telemetry_import`, which has the projects until step 5 has written them. The worker reads it too, or it would take this telemetry for what a deleted project left behind.

Rules that keep this working:

- Never edit, rename or remove a migration that is on `main`
- Before a release, run `bun run export:keep`. It adds a file to `apps/web/src/server/transfer/fixtures` when the schema has changed, and a test imports every file there. The release stops when it is missing

## What an import changes

| Thing | After the import |
| --- | --- |
| Settings | Encrypted again with the secret of this installation. If the old secret had changed before the export, the page says how many could not be read |
| Alert rules | Watch from the moment of the import. Incidents that were open end at the time of the export |
| Uptime checks | Run at once. An address that was down counts as down from the first check that fails, not from before the export |
| Messages that were waiting | Marked as failed, so nobody gets an alert from last year |
| Explanations that were being written | Removed. People can ask again |
| Age of the telemetry | Counts from the import, or the worker would delete a file that is older than 30 days right away. `telemetry_import` has that moment. The [size limit](retention.md) still counts, and it takes the oldest days first |
| Days and size limit for telemetry | The same as before, also on a machine with a smaller disk |
| API keys | The same, so apps that still have them go on sending. The receiver needs up to 30 seconds to notice |

Into an installation that is already in use:

- An organization or project that is here already stays as it is, with everything in it, and is skipped. Importing the same file twice adds nothing
- People are the same when their email is. The account that is here keeps its name and password, and joins the organizations from the file. Nobody becomes the person who manages this installation
- Accounts that are in no organization of the file are left out
- A project whose address is taken gets the next free one, such as `shop-2`
- Email settings and the days that telemetry is kept stay as they are here
- Telemetry that is here, from before the file was made, also counts as new from the import. Both are in the same partitions

## Limits

- The download is made while it runs, so it needs no space on the server. The page only knows that everything was sent, not that the browser saved it
- The file goes up in parts of 8 MB, because reverse proxies cut off long uploads. When a proxy refuses that size, the page goes on with 512 KB. nginx refuses more than 1 MB by default
- One export and one import run at a time, and a new one takes the place of the old one. An upload that stands still for 10 minutes ends
- Both only live in the memory of `web`. If it restarts, start again
- Everything or nothing: there is no export of a single organization or project

Measured with the containers of `docker-compose.yml` on 4 cores: 5.5 million records are a file of 219 MB. Exporting took 29 seconds and importing 95. `web` never used more than 300 MB of memory.

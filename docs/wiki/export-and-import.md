# Export and import

Data as one file, for people who stop using Vittas and may come back, and for moving to another machine. There are two kinds:

| File of | Who makes it, and where | Where it can be imported |
| --- | --- | --- |
| The whole installation | The person who installed Vittas, at **Server settings > Export and import** | On the first page of a new installation, before there is any account, or on the same page of one that is in use |
| One organization, or one of its projects | An owner or admin, at **Organization settings > Export and import**, or **Settings > Export** of the project | On the page of any organization where they are an owner or admin, in the same or another installation |

Each page only takes its own kind, and says where the other one goes. The reasons are in [ADR 0049](decisions/0049-customers-move-their-own-data.md).

## The file

`vittas-2026-12-27.tar.age`, or `vittas-Shop-2026-12-27.tar.age` for a project called Shop, is a tar file, encrypted with a password in the format of [age](https://age-encryption.org). It opens without Vittas:

```sh
age -d vittas-2026-12-27.tar.age | tar x
zstd -d postgres/project/00001.jsonl.zst -c
```

| Entry | Has |
| --- | --- |
| `manifest.json` | When it was made, by which migrations, and what is inside. `format` is 1 for an installation, which also has the `VITTAS_SECRET` that encrypted its settings, and 2 for an organization or a project. Always first, so the page can show it from the first 512 KB |
| `postgres/<table>/00001.jsonl.zst` | Rows as JSON lines, as PostgreSQL writes them |
| `clickhouse/<project ID>/<table>/00001.jsonl.zst` | Telemetry of one project, in parts of 16 MB before compression |

The password is required, because the file of an installation has the secret and with it every API key of an email or AI service, and any file has the addresses of webhooks. Nobody can open the file without it.

### Of an installation

| In the file | Left out, and why |
| --- | --- |
| Accounts with their passwords, organizations, members, projects, API keys, settings, deploys, issues, explanations, questions to AI with their answers, uptime checks with their results, alert rules, destinations, incidents, the monthly limit | Sessions, open invitations, links for a new password and public links. They are signed with the secret, and a new installation has another one |
| Every table of ClickHouse, unless telemetry is turned off for the export | AI assistants and their access. They are connected to the address of one installation |
| | What the jobs of the worker remember about themselves |

### Of an organization or a project

| In the file | Left out, and why |
| --- | --- |
| Projects with their API keys, settings, deploys, issues, explanations, questions to AI with their answers, uptime checks with their results, alert rules with their incidents, and the destinations of these rules | People: members, invitations, and who created, resolved or asked something |
| Only for a whole organization: rules for all projects, every destination, and the monthly limit with its messages | The key of the AI service, because Vittas never shows it again |
| The telemetry of these projects, unless it is turned off for the export | Sample data, public links, and AI assistants |

`apps/web/src/server/transfer/tables.ts` is the list for PostgreSQL, with a condition for the rows that belong to an organization. A new table does not compile until it is in there.

## Old files in a newer version

A file names the migrations that made its tables, so there is no version number to raise. The reasons are in [ADR 0040](decisions/0040-an-export-names-its-migrations.md).

```mermaid
flowchart LR
  File[File] --> Old[Empty databases, with only the migrations the file names]
  Old --> New[The same databases, after the newer migrations]
  New --> Adapt[Rows changed to fit this installation]
  Adapt --> Here[The real databases]
```

1. `createScratch` makes `vittas_import_<ID>` in PostgreSQL and in ClickHouse, on the same servers, with the first 8 characters of the ID of the import
2. The rows go into tables that are exactly like the ones they came from
3. The newer migrations run, the same ones that update an installation
4. `adapt.ts` changes what depends on the installation, see below
5. `moveIn` attaches the telemetry, then writes the rows of PostgreSQL in one transaction. The import is done when that ends, and anything before it can be undone

If anything fails, these databases and the telemetry that was already attached are deleted, and the installation is as it was. After a crash, `web` does that when it starts. It finds the telemetry with `telemetry_import`, which has the projects of an import that is not finished. The worker reads it too, or it would take this telemetry for what a deleted project left behind.

Rules that keep this working:

- Never edit, rename or remove a migration that is on `main`
- When a migration removes or renames an exported table, keep the old name in `FORMER_TABLES` of `tables.ts`. Otherwise older files are refused, and the test of the kept files fails
- Before a release, run `bun run export:keep`. It adds a file to `apps/web/src/server/transfer/fixtures` when the schema has changed, and a test imports every file there. The release stops when it is missing

## What an import changes

| Thing | After the import |
| --- | --- |
| Settings | Encrypted again with the secret of this installation. If the old secret had changed before the export, the page says how many could not be read |
| Alert rules | Watch from the moment of the import. Incidents that were open end at the time of the export, and new issues that were waiting to be told are dropped |
| Uptime checks | Run at once. An address that was down counts as down from the first check that fails, not from before the export |
| Messages that were waiting | Marked as failed, so nobody gets an alert from last year |
| Explanations and answers that were being written | Removed. People can ask again |
| Age of the telemetry | Counts from the import for these projects, or the worker would delete a file that is older than 30 days right away. `telemetry_import` has that moment. The [size limit](retention.md) still counts, and it takes the oldest days first |
| Days and size limit for telemetry | The same as before on a new installation, also on a machine with a smaller disk |
| API keys | The same, so apps that still have them go on sending. The receiver needs up to 30 seconds to notice |

### An installation, into one that is already in use

- An organization or project that is here already stays as it is, with everything in it, and is skipped. Importing the same file twice adds nothing
- People are the same when their email is, or their ID when the email was changed after the export. The account that is here keeps its name, email and password, and joins the organizations from the file. Nobody becomes the person who manages this installation
- Accounts that are in no organization of the file are left out
- A project whose slug is taken here, or was before, gets the next free one, such as `shop-2`
- Email settings and the days that telemetry is kept stay as they are here

### An organization or a project, into an organization

- The projects are added to the organization that the page is about, whatever its name is. Its name, members and settings stay as they are
- A project that is in this installation already is skipped, also when it is in another organization. The same goes for a rule for all projects
- A rule for all projects then watches every project of the organization, also the ones that were there before
- A destination with the same address is the same one. Any other is added
- The monthly limit of the file only counts when the organization has none
- A project whose slug is taken gets the next free one

Anyone who signed up can write such a file, so nothing in it is trusted:

- `TABLE_NAMES` has every table that an export can have. A file with any other one is refused. Vittas may be the superuser of its PostgreSQL, so a file could otherwise write into `pg_authid` and add an account to the server
- Any other organization in the file is deleted first, with all that belongs to it. Foreign keys already made sure that rows only point to rows of the file, and now all of these come along. So nothing in the file can point to a row that someone else has here, such as the deploy behind an issue
- A row whose ID is taken here ends the import, except in the cases above. Nothing that is here is ever changed
- `rowsOf` picks the rows of the organization in the file, and all of them go to the chosen one
- `checkRows` holds names, addresses, intervals and limits to the rules of `packages/contracts`
- Telemetry of any other project is dropped, and so are days that no app could have sent
- A part of the file can have at most 128 MB, and a password that would take long to try is refused

## Limits

- The download is made while it runs, so it needs no space on the server. The page only knows that everything was sent, not that the browser saved it
- The file goes up in parts of 8 MB, because reverse proxies cut off long uploads. When a proxy refuses that size, the page goes on with 512 KB. nginx refuses more than 1 MB by default
- Each person has one export and one import at a time. A new import takes the place of one that is still being sent. An upload that stands still for 10 minutes ends
- At most 3 imports run at a time in an installation, and they are added one after the other
- Passwords of files are tried one after the other, because each one takes 128 MB of memory for about half a second, or 256 MB for a file that the `age` command made. 5 people can wait for it, and the next one hears to try again. One address can open 20 files a minute
- An import stops when less than 2 GB of the disk, or 5% of a small one, are free
- Both only live in the memory of `web`. If it restarts, start again
- A download has to start within a minute, by the person who asked for it. Nobody else can use its link

Measured with the containers of `docker-compose.yml` on 4 cores: 5.5 million records are a file of 219 MB. Exporting took 29 seconds and importing 95. `web` never used more than 300 MB of memory.

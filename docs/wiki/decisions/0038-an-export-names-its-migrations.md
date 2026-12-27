# 0038 An export names the migrations that made its tables

Status: accepted (2026-12-27)

## Context

The project owner asked for [an export that can come back later](../../sources/2026-12-27-export-and-import.md), also after Vitthas was deleted, and into a version that stores data in another way. Nobody knows how old a file will be, and the schemas of both databases change every few days.

We already have code that turns old data into new data: the migrations. They run on every installation that is updated, so they are tested by everyone who updates.

## Decision

- **The version of the data is the list of migrations** that the installation had, from both databases. It is in the manifest of the file. There is no number that someone has to raise.
- **An import goes through databases of its own.** It creates an empty PostgreSQL database and an empty ClickHouse database next to the real ones, runs only the migrations that the file names, writes the rows into tables that are exactly like the old ones, and then runs the newer migrations. The result is what an installation would have if it had never stopped and was updated today.
- **Nothing touches the real databases before all of that worked.** Then the telemetry is attached, which copies no data, and PostgreSQL gets its rows in one transaction.
- **The file is tar, Zstandard and JSON lines, encrypted with [age](https://age-encryption.org)**. All of them are standards, so people can read their data without Vitthas.
- `bun run export:keep` keeps an export of each released version in the repository, and a test imports all of them.

## Consequences

- A change to a schema needs a migration, as before, and nothing else for exports. A migration that drops data also drops it from old files.
- **A migration that is on `main` can't be edited, renamed or squashed**, because files name it. To start over with one new migration during the proof of concept, delete the kept files and say in the pull request that older exports can no longer be imported.
- A new table in PostgreSQL doesn't compile until `tables.ts` says whether it is exported. A new table for telemetry goes in `TELEMETRY_TABLES`.
- A file from a newer version is refused, because its migrations are not here.
- The way the file is packed has a version too, `format`. It only changes when an older Vitthas could not open the file at all.
- An import needs the right to create databases. The databases in `docker-compose.yml` allow it.
- Telemetry needs its space on the disk only once, but JSON is slower to read than a copy of the files of ClickHouse. 5.5 million records took 95 seconds.

## Alternatives

- **A version number with a converter for each step**, the usual way. Every schema change would need the same change written twice, once in SQL and once for files, and the second one would only be tested by us.
- **A format of our own that stays the same**, apart from the tables. Every table would need code in both directions, and whatever someone forgets to add is lost without a word.
- **`pg_dump` and `BACKUP` of ClickHouse.** They restore into an empty database of nearly the same version of the database, can't be merged into an installation that is in use, and need a terminal. They stay the better way for a backup every night, see [Operate](../operations.md#backups).
- **Refusing files of another version.** Someone who comes back after a year would have to find the old version, import there, and then update.

# 0039 The worker deletes old days, by age and by size

Status: accepted (2026-12-27), changes how [ADR 0005](0005-clickhouse-schema.md) deletes old data. What happens when other programs fill the disk is changed by [ADR 0062](0062-old-days-make-room-on-a-full-disk.md)

## Context

`migrate` gave every table a TTL from `RETENTION_DAYS`. That left three holes, and the project owner asked that storage doesn't bloat.

- Nothing limited the size. A log in a loop could fill the disk within 30 days, and a full disk stops ClickHouse and PostgreSQL alike.
- A shorter time did nothing for data that was already there. ClickHouse writes the date of deletion into each part when the part is written, and we told it not to rewrite them. We tried it: after changing 30 days to 7, data from 24 days ago was still there, while a table that had 7 days from the start deleted it at once.
- Only someone who edits `.env` could change it, and nobody could see what was kept or how much disk it took.

## Decision

- A job in the worker deletes whole partitions, first the ones that are too old, then the oldest days until the rest fits the size limit. No table has a TTL.
- The setting is one row in PostgreSQL that the person who installed Vittas changes on a page. `RETENTION_DAYS` and `STATS_RETENTION_DAYS` in `.env` are gone, so there is one place to look.
- Without a size limit of its own, telemetry gets half of the disk. That protects a small machine without anyone choosing a number, and leaves room for merges, which write a new copy of the data first.
- The setting has a table of its own, and is not one of the encrypted settings. Those are forgotten when `VITTAS_SECRET` changes. Here that would mean going back to 30 days, and deleting the rest.
- All projects share one setting, because they share the partitions.

## Consequences

- Dropping a partition takes no longer for a large one, and frees the disk within minutes.
- Nothing is deleted while the worker is down. It catches up when it starts.
- An update forgets what `.env` said. An installation that kept data for longer than 30 days, or that uses more than half of the disk, loses its oldest days about when the worker starts. The release notes have to say so.
- The size limit is for telemetry only. Other programs on the same disk can still fill it, so the page shows what is free.

## Alternatives not chosen

- **Keep the TTL and rewrite the parts after each change.** ClickHouse can do that, but it still can't delete by size, so there would be two mechanisms that both decide what goes.
- **Delete when the disk is nearly full**, whoever filled it. A backup in the wrong folder would then wipe the history of every app.
- **Variables in `.env` next to the page.** Two places for one setting need a rule for which one wins, and a page that explains why a field can't be changed.
- **No size limit unless someone sets one.** People who host their own monitoring find out about a full disk when it is full.
- **A setting for each project or organization.** Rows of one project would have to be deleted out of shared partitions, which rewrites them. It can be added later for projects that need it.
- **A setting for each kind of data.** Two ages cover what is opened and what is only drawn. Six would have to be understood by everyone.

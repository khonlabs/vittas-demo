# 0062 Old days make room when the disk gets full

Status: accepted (2027-01-01). Changes what [ADR 0039](0039-the-worker-deletes-old-days.md) does when other programs fill the disk

## Context

The size limit only counts what Vittas stores. Other programs, images of Docker and backups use the same disk, and nothing looked at what was free. We filled a disk to the end and tried to get out of it from inside Vittas. Nothing worked:

- PostgreSQL refused new connections, so the page, its settings and the worker were gone
- ClickHouse could not delete a day, because it reserves 1 MB before it does
- When it could, the space came back 8 minutes later
- Every container still said healthy

[ADR 0039](0039-the-worker-deletes-old-days.md) decided against deleting for a disk that something else filled, because a backup in the wrong folder would then wipe the history of every app. That is a real loss, but without it all of Vittas stops, and the apps lose what they send from then on.

## Decision

- With less than 3 GB free, the oldest days go before their time, whoever fills the disk. The last 3 days never go for this, so the backup in the wrong folder costs old days and never the whole history
- With less than 1 GB free, ClickHouse refuses to store. That leaves enough for PostgreSQL, for the pages and for deleting. The receiver holds what it has and asks the SDKs to send again
- The worker keeps a file of 200 MB, and deletes it when less than 100 MB are free. Something else can use up the last GB too, and then this is what gets Vittas going again
- Deleting frees the disk at once
- The Storage page says what went early and when nothing is stored, and the logs do as well

## Alternatives

| Alternative | Why not |
| --- | --- |
| Only warn, and delete nothing | A disk fills up at night, and whoever gets the warning in the morning has no data of that night |
| Delete down to today | It would hide for weeks that something else eats the disk, and then there is nothing left to compare a deploy with |
| A limit for the volume of ClickHouse | Docker has none for its usual volumes, and it would not keep the others from filling the disk |
| Reserve a share of the disk, such as 10% | On a disk of 2 TB that is 200 GB which nobody may use. What a merge and the databases need doesn't grow with the disk |

## Consequences

- An installation that has less than 3 GB free loses its oldest days right after the update. The release notes have to say so
- The worker takes 200 MB of the disk
- A machine with less than 1 GB free stores nothing. It did until now, until nothing worked any more

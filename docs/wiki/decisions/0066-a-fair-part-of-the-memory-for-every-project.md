# 0066 A fair part of the receiver's memory for every project

Status: accepted (2027-01-02). Changes what [ADR 0046](0046-refuse-data-instead-of-splitting-traces.md) says about shares of projects and about when a request starts to count

## Context

ADR 0046 gave all projects one ceiling and no shares, because an installation belongs to one small team. Since [ADR 0044](0044-anyone-can-sign-up.md) anyone can sign up, so a stranger can have a valid key. It doesn't take bad intent either: an app that logs in a loop is enough. We measured what one key can do with the default of 256 MB:

- **Full memory.** At the ceiling whoever asks first gets in, and the loudest asks most often. 25 small batches of another project were refused 18 to 64 times, and the longest waited 7 to 27 seconds
- **Uploads.** Only what was read counted. 100 uploads of 15 MB at once took the process to 1,611 MB
- **Rows.** Every row repeats the names that a request has once. A request of 3 KB became 130 MB, and two of them filled the ceiling for everyone

## Decision

- **A project may hold 16 times as much as it leaves free.** One alone gets 94% of the ceiling. With several that send too much less is free, so each may hold less, until all have equal parts. Something always stays free for a project that held nothing before
- **A request counts from the moment that it is on its way**, with the size that it announces, or 16 MB when it announces none. Later its spans and rows count instead
- **One request can become 64 MB** in the database, which is 4 times the largest body. Above that the answer is 413
- Assembling traces stops after 50 ms, so that requests get their turn, and goes on after that

## What it does

| One project, with the default of 256 MB | Before | Now |
| --- | --- | --- |
| Memory of the process with 100 uploads of 15 MB at once | 1,611 MB | 325 MB |
| Requests of 3 KB that become 130 MB | Two fill the ceiling | 413 |
| 25 batches of a quiet project next to one that logs without a pause | 18 refused, the longest waited 7.3 s | None refused, the longest took 0.2 s |

## Alternatives

| Alternative | Why not |
| --- | --- |
| The same share for every project | Nobody can use what the silent ones leave, and most installations have one busy project |
| Equal parts of the ceiling, for the projects that hold something at this moment | A project alone fills the ceiling. The next one is refused until it is emptier, and then again whoever asks first gets in |
| A limit of requests per second for each project | What a request costs differs a thousand times, and a number that fits every machine doesn't exist |
| Shares for organizations instead of projects | Whoever wants more than a fair part can sign up twice as easily as create two projects. It needs a limit on what one organization may store, which is the next step of ADR 0044 |

## Consequences

- A project alone gets 6% less of the ceiling than before
- `INGEST_MEMORY_MB` has to be at least 32, because the largest request has to fit and leave something free
- A client that sends without a `content-length` counts as 16 MB until it is read, so it gets in less often when the memory is nearly full
- Someone with many projects gets many parts

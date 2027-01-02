# 0063 Several fingerprints lead to one issue

Status: accepted (2027-01-01). Adds to [ADR 0010](0010-group-errors-by-place.md)

## Context

An issue was found by the fingerprint of its error, and a fingerprint only knows the error it was made from. That had two costs:

- A message with a word that no pattern takes for a value, such as the name of a product or a time zone, opened an issue for each word. More patterns never end, and each one can take a word for a value that tells two errors apart
- Every better rule for grouping gave known errors another fingerprint. After an update of Vittas all of them opened again as new ones, and what a team had resolved, ignored or had explained stayed with the old issues

.NET adds a third. It moves small functions into the ones that call them when they run often, and then leaves them out of the stack, so one error had two fingerprints some time after every start.

## Decision

- The table `error_fingerprint` leads each fingerprint to its issue. `ingest` still works out the fingerprint by itself, and everybody who counts an error asks for all fingerprints of its issue
- The worker **learns** that messages are the same error when at least 5 different ones have the same type, place and line of code in the same version, at least half of their text in common at the start and the end, and a part between of at most 2 words. The row of each fingerprint keeps what is needed for that, so it is not forgotten when the telemetry expires
- The first message of a new version joins what was learned before, because its line may have moved
- The grouping method has a number. After an update the worker reads the latest occurrence of each known error again, and leads the fingerprint that the new method gives it to the issue that it has. A test fails when the method changes and its number doesn't
- Of several issues that turn out to be one, the oldest stays. It keeps the earliest start, the explanations of all of them, and what a person decided about any of them. Ignored counts before resolved, and resolved only as long as the error did not happen after that. Joining issues never sends a message

## How it was measured

`bun run eval:learned` takes every `throw` of the packages that Vittas installs, 15,362 in code of hundreds of authors, and lets those with a value in their message happen with 8 different ones. 72% of these causes end as one issue instead of 8.

| Messages needed | Joined pairs that are right | Places that mix causes, of 9,118 |
| --- | --- | --- |
| 3 | 99.3% | 84 |
| 4 | 99.4% | 52 |
| **5** | **99.7%** | **20** |

Before choosing it we compared other rules on that code and on 26,000 `raise` statements of Python packages. Without the line of code, 10% to 21% of the joined pairs were wrong, and about 30% when longer parts could differ too. The line is what makes it safe.

## Alternatives

| Alternative | Why not |
| --- | --- |
| Learn from 3 messages | Joins four times as many that are not the same. The price of waiting for 5 is 4 issues that become one a little later |
| Join everything that the same line throws | One line often passes on what another service said, and each of those is a cause of its own |
| Keep the fingerprint in the receiver in step with what was learned | Every receiver would have to ask for it before it writes, and could not start without PostgreSQL |
| Give errors a new fingerprint and migrate all of ClickHouse | Rewrites the largest tables for each change of the method |
| A button for "these are the same" | Useful, but the rules above do most of it. The table is ready for it |

## Consequences

- Improving the grouping no longer costs a team its work, so the method can get better after there are users
- The issues of the first 4 messages appear and disappear. Links to them, also in messages that were sent, open the issue that stayed
- An error in Go is never learned, because its place is where it was returned. Neither is one in minified code, where everything is in one line
- An app that sends the same version after every deploy learns again when its lines move
- An update of an SDK that changes what it sends still opens known errors again, because the stored occurrences are in the old form

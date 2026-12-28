# 0048 Environments never mix

Status: accepted (2026-12-28)

## Context

Every request says which environment it ran in, but only deploys and the filter of the requests page used that. Everything else counted all environments together. A team that tests on staging saw its test errors next to those of its users, one issue for both, and response times that described neither. Resolving an error on staging also closed it in production. A slow external service in production could go unnoticed because staging called a test account that answers at once.

Most small teams have one environment, so whatever solves this must not add anything to look at for them.

## Decision

**What Vittas finds belongs to one environment.** Errors have their environment in the fingerprint, and every detector compares within one. The same problem on staging and in production is two issues, with a status and a suspected deploy each.

**People look at one environment at a time.** A select in the header counts for every page. It starts with the environment that users are on, found by its name, and is hidden while there is only one. When a service that doesn't say where it runs would be left out, the page starts with all of them, because nobody would notice what is missing.

**An alert rule watches one environment**, and a new one starts with the one that users are on. All of them together is a choice that people have to make, except when that is the only way to watch every project and service of the rule.

**An environment is known from requests**, like services and routes. Nobody has to create it, and it disappears 30 days after its last request.

## Consequences

- The IDs of errors, repeated queries and slow external services changed. The migration resolves the open issues of these kinds, because nothing would ever find them again. The ones that still happen open as new issues, and a rule for new errors sends a message about them once.
- An app has to say where it runs. The SDKs read the variable that is usual for the language, and a staging that also runs with `NODE_ENV=production` looks like production until the app sets `environment`.
- Each SDK reads another variable, so a project with several languages often has a named and an unnamed environment for one real place. It works as before, with everything together, until every app names it.
- A name that we don't recognize as production, such as `th-1`, can make a project open with another environment. People see that in the header, and the choice stays in the URL.
- An environment for every pull request adds a line to the select for 30 days, and the same error opens an issue in each.

## Alternatives not chosen

- **Only filter the pages** and keep one issue for all environments. The status would still be shared, and the detectors would still compare two different systems.
- **A project for each environment.** This works without any change, but people would have to set up every project twice, and Vittas could not say that an error on staging is also in production.
- **Show all environments first.** Nothing is hidden this way, but the first number people see would mix tests with users.
- **A setting for the main environment.** One more thing to set up, for the few projects where the name does not tell.

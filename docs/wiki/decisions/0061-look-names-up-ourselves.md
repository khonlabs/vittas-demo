# 0061 Look up names ourselves, for every address that people enter

Status: accepted (2027-01-01). Holds for `web` and `worker`.

## Context

Vittas calls addresses that people enter: uptime checks, webhooks, an email service, a self-hosted AI model, and the document in which an assistant describes itself. Anyone can sign up, so some of them are chosen by strangers.

`fetch` and `dns.lookup` ask the C library where a name leads. It does that on a few threads that the whole process shares, and a name whose server is silent keeps one of them for about 10 seconds. 50 addresses with such names were enough to stop everything else in the worker. A query of another job to ClickHouse took 26 seconds or failed, and a healthy address of another organization was saved as down. A time limit didn't help, because the lookup ignored it.

## Decision

- **`outbound` is the only way out to an address that somebody entered**, also for organizations that may reach the private network
- **`lookUp` in `packages/runtime` asks the name servers itself**, with the resolver that Bun brings along. That one waits without a thread, and ends when the request does
- It follows the rules of the C library in our image, so every name leads where it did before. It reads `/etc/hosts`, which has `host.docker.internal`, and the name servers, `search` and `ndots` in `/etc/resolv.conf`. In Docker the name server is the one that knows the other containers
- The request goes to one of the addresses that were found and checked. When nothing listens there, the next one gets it

With 200 silent names, a query to ClickHouse now takes 11 ms, and the healthy address answers in 3 ms.

## Consequences

- One organization can't hold up the others with names, whoever runs their name server
- **Names that only the C library knows don't work**, such as `.local` names of a Mac. In the Docker image there are none
- **An HTTP proxy for outgoing requests gets an IP address and not a name**, and the name has to be known inside the network. A network whose proxy decides by name has to let Vittas out directly
- Providers of AI with a fixed address still use `fetch`, because nobody enters that address
- An SMTP server isn't called with HTTP, so `outbound` has nothing to do with it. Only the person who installed Vittas enters one
- The databases are found through the C library too. Nothing that strangers enter gets in front of them any more

## Alternatives not chosen

- **Only limit how many lookups run at once.** The ones of a stranger would still wait in front of everybody else's, or need a limit for each organization in every place that calls an address
- **More threads**, with a setting of the runtime. It moves the number of names that it takes, and one organization can have any number
- **Plain `fetch` for organizations of the operator, as before.** An outage of the name server of their own addresses would still stop the worker

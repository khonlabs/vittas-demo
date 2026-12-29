# The SDK for PHP

`sdks/php` is a package for Laravel 12 and 13. It has what `packages/sdk` and `packages/sdk-nestjs` have for NestJS, with the same attributes and the same rules. [Framework adapters](adapters.md) explains those, and this page has what is different in PHP. How to use it is in its [README](../../sdks/php/README.md).

| Folder in `src/Internal` | Job |
| --- | --- |
| `Core` | Requests and jobs with their steps, errors, stacks, and what belongs to the app |
| `Clean`, `Send` | Removes personal data, by [the list](../../sdks/cleaning.json) that the SDKs of all languages follow. Reads the settings, finds the version, sends OTLP |
| `Web` | Requests, middleware, controllers, views, Livewire, Lighthouse, Octane |
| `Work` | Jobs of a queue, commands, the schedule |
| `Database`, `Outgoing`, `Service` | Queries and Redis, HTTP and email, the app's own classes |
| `Logs`, `Metrics` | The log of Laravel, the process and its pool, the app's own numbers |

The class `Vittas` is all that an app may call. `tests/app` is a shop that the tests run with PHP's own server, PHP-FPM, Octane and queue workers, on the oldest and the newest Laravel.

## How it works

PHP starts the app again for every request, so starting has to be cheap and nothing can be kept for the next one. [ADR 0041](decisions/0041-php-sdk-sends-by-itself.md) has the reasons why it does without OpenTelemetry.

- **Laravel finds the service provider by itself.** It watches from `register()` on, so the time that other packages take to start is a part of "boot the app". That step starts when PHP got the request, before any code ran
- **Laravel says most things with events**: queries, jobs, commands, logs, email. Where it only tells the end, as for Redis, the step starts as long before as the event says
- **What it doesn't say is measured by standing in for an object** with `extend`: the two dispatchers that call controllers and closures, and the engine that renders views. An object that the app put there itself is left alone
- **Middleware is a list that Laravel reads for each request.** The SDK puts a function of its own in front of each one and behind the last. They only watch, and are gone from the list before the first one runs, so the middleware gets the same objects and Laravel finds the list that it knows. This happens after everything has started, so what other packages add is measured too and never lost
- **A failed query, email or job has no event.** The SDK remembers the calls that are open, and an exception of the right kind that passes ends the last one. A call that is still open when the step around it ends has failed, and the app caught the exception, so only its general type is known. A call that starts inside of another does not end it, because an app can put a query in front of every other
- **A job hangs from the step that asked for it**, not from the one that puts it into the queue. With `afterCommit` that comes later or never, and `Queue::bulk()` does not tell about it. The span says that its parent ran in another process, so a job that another job asked for still counts on its own
- **The sampled flag that goes out is the decision of the app's own OpenTelemetry**, or else the one that came in, also through a queue. Only when there is neither, the trace is one to keep, or an app behind this one that keeps 1% of its traces would suddenly keep all. Vittas gets every step either way
- **The events of Redis stay off unless the app turns them on.** The SDK gives each connection events that nobody else hears. Otherwise Telescope, OpenTelemetry and the listeners of the app would record commands that they don't record without it
- **`COMMIT` ends when the database is done**, not with what waited for it, such as sending a job or an email
- **Everything is sent after the answer**, in one request for each kind of data. Shutting down also happens after `exit`, a fatal error and a caller that has left
- **A process that lives longer** sends less often: a queue worker at most once a second between jobs, and a long command every 5 seconds. Octane sends after each answer. A worker of a queue sends only between two jobs, because Laravel still counts the timeout of a job right after it, and would stop the worker while it sends
- **A command can go on for weeks**, so its trace stops at 4,096 steps. What a failed step means is only known at the end, but no more than 200 wait for it. The app went on after those before, so it has dealt with them
- **`pcntl_fork` copies everything that waits, and shares the connections.** A copy of the process drops both, and sends only what it does itself: its log, its numbers and its jobs. Every way in and out of the SDK leads through `Sdk`, which notices that the ID of the process is another one
- **What the processes have to tell each other is in three small files** in `storage/framework/cache`: that the receiver does not answer, which version the code has, and when the pool was last measured. Without them, every request would find out by itself. The process that tries again says so before it does. Otherwise all of them would wait for the same receiver at the same moment, and nobody would answer the requests of the app. A receiver that takes longer than a second counts as one that does not answer, except for commands and workers, which have the time
- **What waits is small.** Lines of a log wait as text, and after 1,024 steps and lines or 1 MB a request packs them, which takes a tenth of the memory. When the app has used up its memory, the SDK lets PHP take 16 MB more at the very end, or the trace of that request would be lost
- **Everything that Laravel calls goes through `Safely`**, which turns a mistake of the SDK into one warning an hour in the log of PHP

With PHP 8.5, the connection to the receiver stays open from one request to the next. Behind HTTPS this saves about 1 ms of CPU for each request.

## Overhead

One run by hand on 4 cores, with PHP-FPM 8.3, OPcache, cached settings and routes, and a receiver on the same machine. The answer is what the caller waits for. CPU is everything, also what happens after the answer.

| Request | Without | With the SDK | And the extension |
| --- | --- | --- | --- |
| Nothing but JSON | 3.1 ms, 3.1 ms CPU | 3.5 ms, 3.8 ms CPU | 4.1 ms, 4.5 ms CPU |
| A guard, Redis and 3 queries on PostgreSQL | 21.9 ms, 12.5 ms CPU | 23.8 ms, 14.8 ms CPU | 24.3 ms, 15.2 ms CPU |

SDK 0.13.0 takes the same for a short request, within what such a run can tell. For one with 300 queries and 5 lines of a log, it adds 8.0 ms of CPU where the version before added 10.6, and the caller waits 5.7 ms longer instead of 8.2. Most of what is left for a short request is the request to the receiver, and loading the classes.

`eval:overhead` does not include PHP yet, so these are not numbers for the thesis.

## Apps with their own OpenTelemetry

Both can run in the same app. A shop with the extension and the instrumentation of OpenTelemetry for Laravel, PDO and Guzzle recorded the same spans with the SDK as without it, about 1,465 in a tour of 39 requests and 116 for a queue, and Vittas had every request and job. A call to another service then carries the trace of OpenTelemetry, because it writes the header last.

The SDK does not add its steps to it, unlike in the other languages, for the reason in [ADR 0041](decisions/0041-php-sdk-sends-by-itself.md#consequences). Such an app sends to Vittas with what it has. Then the names of its stack traces are read too, because the SDK of OpenTelemetry writes them the way Java does.

## Tried in a real shop

On 2026-12-29, a shop with Sanctum, Horizon, Telescope, Pulse, Livewire, PostgreSQL and Redis was built outside the repository, once with the SDK and once without. It ran on PHP-FPM with nginx, on Octane with FrankenPHP, and on Apache.

- All 39 kinds of requests had the same answer with and without the SDK, on all three
- With 12 callers at once, Vittas had each of the 5,300 requests once. A single worker of Octane used as much memory after 1,400 requests as before
- When Vittas hung for 5 seconds during 900 orders, Octane and Horizon lost nothing. PHP-FPM can't keep anything for later, so 114 of 900 requests were missing
- No email address, password or token that the shop had seen was in any of 340,000 rows
- Reloading PHP-FPM ends requests at once unless `process_control_timeout` is set, with and without the SDK. With it, nothing was lost

## What is not measured, and why

- **Methods of the app's own classes without the extension.** PHP can't put anything around a method while it runs
- **How busy PHP-FPM is, before PHP 8.4.28 and 8.5.13.** Only `fpm_get_status()` knows it, and in older versions it can end the process with a crash when several requests ask at the same time. The name of the pool and its processes come from `/proc` in every version
- **A Redis that can't be reached.** Laravel only tells about commands. The exception is at the step around it
- **Ticks and concurrent tasks of Octane.** They run in processes that no request belongs to
- **Reverb**, the server for WebSockets. It is a program of its own, and the app hears from it only through events
- The rest is in the [README](../../sdks/php/README.md#what-it-does-not-measure)

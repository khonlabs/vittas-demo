# Error grouping

Errors with the same cause become one issue, so the team fixes a thing once and knows if it comes back. The reasons for this method are in [ADR 0010](decisions/0010-group-errors-by-place.md).

An exception behind a 4xx answer is no error. The app told the caller what is wrong with the request, such as a 404 for an order that does not exist, or a 409 after the database refused a duplicate. `isRefused` in `packages/core/src/assemble.ts` decides this from the status of the request, so it holds for every framework. The step still shows as failed in the trace. An app that answers every error with a 4xx hides its own mistakes this way.

## One error or several

Every layer that an exception passes records it, so one failure arrives many times. `groupOccurrences` in `packages/core/src/assemble.ts` counts it once.

- The same type and message within one request is one error, also when several steps ran into it
- Two requests of one trace that failed in the same way have an error each, such as three attempts to call a service. Jobs from a queue are requests in this sense
- When one request waited for the other, the error came from there and is counted once, where it is innermost. Both requests show it as the reason they failed

## What decides

`groupingOf` in `packages/core/src/fingerprint.ts` picks the parts, and `fingerprintOf` combines them with the service and its environment into an ID. The same error on staging and in production is therefore two issues, and resolving one leaves the other. The page of each links to the others. The page calls the same `groupingOf` to explain a group, so the explanation always matches what the system does.

| Part | Rule |
| --- | --- |
| Type | `exception.type`, as the SDK sent it |
| Message | Values that belong to one occurrence, such as IDs, emails, IP addresses and quoted text, are replaced by the kind of value. `message.ts` takes a word for an ID when it has digits in it, or when its letters follow each other as no word has them |
| Place | The app function at the top of the stack, without line numbers. `packages/core/src/stack` reads stacks of JavaScript, Go, Python, Java, PHP and .NET, and knows which lines belong to libraries |
| Route | Only used when no function can be found that says which part of the app it was |

Some functions say too little, so the place goes on from them:

- **Code that serves many parts.** In a folder such as `lib`, `utils`, `core`, `db` or `clients`, the caller counts too
- **A function without a name.** It counts as the function around it. That one is in the same file further down in the stack, or Go, Java and .NET say it in the name, as in `auth.RequireRole.<anonymous>`. Without one its file and the route decide. The route also counts for a handler that is written inside `main`, `setupRouter`, `MapOrders` and the like
- **An error that an app in Go handed to `vittas.RecordError`.** Errors in Go have no stack, and many apps answer all of them in one function. The caller of that function counts too, or the route when the handler has returned already

Two exceptions:

- When no connection can be had, or it was lost, only the type and message count, because one outage, one broken network or one full pool breaks every place that needs it. `no-connection.ts` has how Node.js, Bun, Go, Python, Java, PHP, .NET and the common drivers say it, such as `connect ECONNREFUSED ...`, `socket hang up`, `timeout exceeded when trying to connect` from `pg` and `sorry, too many clients already` from PostgreSQL
- What reading broken JSON fails with in each language, such as `SyntaxError` or `JSONDecodeError`, ignores the message when the place or route is known, because the message depends on the input

## What one message can't tell

A fingerprint is made from one error, so it can't know that `Unknown time zone Mars/Olympus` and `Unknown time zone Bangkok` are the same. The worker can, because it sees all of them. It leads several fingerprints to one issue in the table `error_fingerprint`. [ADR 0063](decisions/0063-several-fingerprints-lead-to-one-issue.md) has the reasons.

- **Messages that differ in a word.** `learnedErrors` in `packages/core/src/learned-errors.ts` takes the word for a value when 5 different messages come from the same line of the same version, have the same type and place, and are equal but for a part of at most 2 words. The first 4 have an issue each until then. Errors in Go and minified code are left out, because their line says nothing
- **Another grouping method.** After an update of Vittas the worker reads the latest occurrence of every known error again, and leads its new fingerprint to the issue that it has
- **Functions that .NET moves.** .NET puts a small function into the one that calls it when it runs often, and leaves it out of the stack from then on. An error with the same type and message that looks the same without its top function is the same error. This counts only for what the code of the app throws itself

Issues that turn out to be the same error become one, in `apps/worker/src/errors/join-issues.ts`. The oldest stays, with the earliest start, all explanations, and what someone decided about any of them. A link to one of the others opens it.

## What an error did

An app that retries a call, or that answers from its cache when one fails, has errors that nobody noticed. They are kept like all others, but they must not look like the ones that broke something. So each occurrence has an `impact`, which `packages/core/src/handled-errors.ts` works out from the whole trace, and an issue has the worst one of its error. [ADR 0064](decisions/0064-an-error-says-what-it-did.md) has the reasons.

| Impact | When | The issue |
| --- | --- | --- |
| `uncaught` | Nothing in the app caught it, as the SDK says with `fw.uncaught` | Open, and its page says so |
| `failed` | Its request or job failed because of it | Open |
| `unknown` | Its request or job still runs or never arrived, or code of the app threw it outside of one, such as in a timer | Treated like `failed`. Its page and messages say that this isn't known |
| `handled` | A step around it ended well or failed with something else, and the request was fine or is known to have failed because of another error | Open, in a group of its own below the others |
| `background` | A library ran into it outside of any request, and no code of the app is in the stack | In the tab **Background**. It counts nowhere |

- **How an error is followed.** SDKs record an error once, at the innermost step. A step around it failed because of the same error when its status has the same message, or when it threw an error of its own within 5 ms after the inner step ended, as in `catch { throw new CartError() }`
- **When in doubt it did harm.** A request that failed without a known reason failed because of every error in it
- **What arrives in parts.** In a request or job of more than 60 seconds, a step is [stored before the end](sampling.md#resilience), so an error in it is `unknown` and has no route at first. It is an issue and a message at once all the same. When the request has arrived, the worker follows the error through the stored steps to it, and corrects what is stored about it: `settleEarlyErrors` in `apps/worker/src/errors/early-errors.ts`. From then on the counts per route, the suspected deploy and alert rules about that route treat it like any other error. It looks at errors of the last day, every 10 seconds
- **What is known counts more.** An error that the app handled doesn't look worse while the next job that handles it still runs. An issue is only `unknown` while nothing is known about any of its errors
- **It never gets better by itself.** When an error that was handled for weeks fails a request, its issue moves up and is news at that moment, like a new one, with new evidence and its own [suspected deploy](#the-suspected-deploy). Only an error that comes back after someone resolved it starts from what it does since then

## From errors to issues

`apps/worker/src/jobs/group-errors.ts` runs every 10 seconds. It reads all of `error_groups` and saves only the errors with something new. The rules for saving are in `apps/worker/src/issues.ts` and shared by every kind of issue.

- A resolved issue reopens when it happens after the moment it was marked as resolved. Old traces that arrive late don't count
- An ignored issue doesn't reopen, but still remembers when it was last seen
- The title and evidence follow the data for the first two hours after it was new, came back or got worse, then stay fixed, so an AI explanation keeps pointing at the same evidence. How often it happened is not part of it, because that changes all the time. Pages, assistants and the AI get the last 24 hours from ClickHouse
- The route of an error is filled in whenever it becomes known, also after those two hours
- `saveIssues` returns the issues that are worth a message now: open, not `handled` or `background`, and a moment ago they did not exist, were resolved, or had done no harm yet. `isWorthAMessage` is the SQL for that, so it is decided in the statement that saves the issue and two workers can't both say yes

The web app reads groups from ClickHouse and adds the status from `issue`. A new error therefore shows up before the worker has seen it.

## What the page adds

An error page answers five questions. `get_issue` gives the same to [AI assistants](assistants.md).

- **Did it hurt anyone?** The requests of the service with this error in the last 24 hours, and how many of them failed because of it. A request that failed for another reason doesn't count
- **Where does it happen?** The most common routes and versions with their share, which `apps/web/src/server/queries/occurrences.ts` counts, and the other environments that have the same error
- **Since when?** When it was first seen, came back or began to fail requests, and how long after the last deploy that was
- **Did it take the app down?** An error that nothing in the app caught has a notice at the top. What it ends depends on where it happened: a task of asyncio or .NET, a thread of Java or Python, or the whole process with the work of everyone, as on Node.js, Bun and Go. An SDK doesn't say which, so the notice names all three. Below the shares is the process of the latest one: the runtime, the machine and how long it had been running. See [Errors that end the app](adapters.md#errors-that-end-the-app)
- **What happened right before?** The last 20 logs of the latest request with this error. Outside a request, the logs that the same service wrote outside of requests in the minute before

## The suspected deploy

Most errors that start some time after a deploy have nothing to do with it, and a wrong name makes someone roll back a good version. So a deploy is the likely cause only when chance is a poor explanation. `isLikelyCause` in `packages/core/src/blame.ts` decides, and `apps/worker/src/errors/suspects.ts` counts what it needs. [ADR 0065](decisions/0065-blame-a-deploy-when-chance-is-unlikely.md) has the reasons and the numbers.

All of this has to hold. Otherwise the page says "First seen 23 h 56 min after 1.1.0 was deployed" and names no cause.

- **It brought the version that the error first happened on**, in the same environment and at most 24 hours before. When the app sends no version, it is the latest deploy before the error
- **The error came soon.** The requests on the new version until the error are at most 5% of those on the version before, counted on the routes that have the error. After 1,000 requests without it, it has to be among the first 50. An error outside of a request counts all requests of the service
- **The first requests don't show that the version was fine.** When many went well and then a certainly larger share failed, something else started it, such as an external service. This needs at least 5 errors, so a deploy can be named at first and cleared a little later

Two things change what counts as soon:

- **A new route.** Nothing could fail there before, so what has to come soon after the deploy is the first request to the route
- **Changed files.** When CI sends them and one is in the stack, the error may come later. How much later depends on how often deploys of this service change that code anyway, so `server.ts` proves little and a file that nobody touched for months proves much

An error that the app handled is only blamed on a deploy that changed the code it came from, and one from the background on none. After two hours the suspect stays fixed, like the evidence.

An error that comes back after it was resolved follows the same rules, counted from the moment it was marked as resolved. So does one that the app handled until it began to fail requests, which `issue.worsened_at` remembers.

## Accuracy

`bun run eval:fingerprint` measures against real errors of real apps whose cause is known. Every app runs in two versions, with shifted line numbers, rearranged code and another folder, and needs a real PostgreSQL.

- **JavaScript:** an Express, a Fastify and a NestJS app, with 402 errors from 61 causes. The whole set runs on both Node.js and Bun, because the two runtimes give different messages and stacks for the same code
- **The other languages:** one shop with the same 35 causes in Go, Python, Java, PHP and .NET, each with our SDK. Go has it twice: once with every service traced, and once where the services know nothing of Vittas and one function answers all errors, which is the hardest case

| Runtime | App | Precision | Recall | F1 |
| --- | --- | --- | --- | --- |
| Node.js and Bun | Express, Fastify and NestJS | 100.0% | 91.8% | 95.7% |
| Go | Gin, services traced | 95.0% | 89.5% | 92.2% |
| Go | chi, one function for all errors | 94.3% | 77.8% | 85.2% |
| Python | FastAPI | 100.0% | 94.5% | 97.2% |
| Java | Spring Boot | 100.0% | 91.2% | 95.4% |
| PHP | Laravel | 100.0% | 95.1% | 97.5% |
| .NET | ASP.NET Core | 94.8% | 85.4% | 89.8% |

Together these are 1,805 errors, and 2,207 with the JavaScript apps on both runtimes. This is how common methods do on all of them:

| Method | Precision | Recall | F1 |
| --- | --- | --- | --- |
| Type only | 23.8% | 99.4% | 38.4% |
| Type and exact message | 60.6% | 60.9% | 60.7% |
| Exact stack trace | 96.3% | 21.1% | 34.6% |
| Type and all app frames | 87.4% | 77.9% | 82.4% |
| Type and the top app frame | 47.7% | 97.6% | 64.0% |
| **Vittas** | **98.3%** | **89.9%** | **93.9%** |

The numbers count pairs of errors. Precision is the share of pairs we grouped that really have the same cause. Recall is the share of pairs with the same cause that we grouped. `accuracy.test.ts` has a minimum for every language, which keeps the numbers from getting worse.

`bun run eval:blame` measures the [suspected deploy](#the-suspected-deploy). At most 5% of the errors that no deploy brought get one as their cause, where it was 71% for a team that deploys every weekday and every error within a day counted.

`bun run eval:learned` measures what the worker learns from several messages, which the numbers above leave out. It lets every `throw` in the packages that Vittas installs happen with 8 values, 15,362 at 9,118 places. 72% of the causes with a value in their message become one issue instead of 8, and 20 places get an issue that mixes causes. The apps above have at most 3 different values for most causes, too few to learn from, so their numbers stay the same with it.

**Limits of these numbers.** The causes were planted by the authors of the sample apps and don't come from a real system. Only the first measurement of an app says how the method does on code that it has never seen. For the Fastify and NestJS apps that was 94.4% precision and 87.7% recall, with a method tuned on the Express app. For the other languages it was 80.1% to 95.0% and 84.2% to 96.3%. What those measurements showed then led to the rules above, so the tables are not a forecast for the next app.

## What is still grouped wrongly

- Words that change but have no quotes and look like ordinary words, such as product names or time zones, are split into several groups until the worker has seen 5 of them. Longer parts that change, such as a list of products, stay split
- Moving or renaming a function creates a new group
- A shared HTTP client outside a shared folder merges two destinations that fail in the same way
- An error without a function of the app is told apart by its route. In a request that still runs it has none yet, so for that long the same error of two routes can be one issue, or have another issue than before. That is 17% of the errors below, and with no route at all the precision would be 92.7%. When the request ends, the error joins the issue that it belongs to, but two routes that were one issue stay one
- Two databases of one service whose pools are both full become one group, because `pg` doesn't name the database
- Two mistakes of the language itself in one function, when its message doesn't say what was missing, as for a nil pointer in Go and a null reference in .NET
- Minified code has lost its function names. The SDK for JavaScript [finds them with the source maps](adapters.md#errors-of-a-built-app), so only a build without maps makes new groups with every deploy
- Bun leaves functions that end with `return other()` out of the stack, so the place moves to the caller, or the route is used
- Stacks of languages other than JavaScript, Go, Python, Java, PHP and .NET are not read, so the type, message and route are used
- An error of Go has no stack of its own, so its place is the function that returned it. Two causes that pass through the same function differ only by their message, and one cause that two handlers hand over is two groups

## Changing the method

1. Change `fingerprint.ts`, `message.ts` or a file in `stack`, and measure with `bun run eval:fingerprint`
2. When errors get another fingerprint, a test in `accuracy.test.ts` fails. Raise `GROUPING_METHOD`, and put the new value into the test. The worker then keeps the issue of every error that it still has an occurrence of

This works with the stored stacks. A change of what an SDK sends is another matter: the next error has another stack than the stored one, so known errors open again.

## Adding samples

1. Add a cause to an app in `tests/fingerprint`, and how to trigger it in `samples.ts`. A cause in `tests/fingerprint/languages` belongs in the app of every language. Its lines that end with `v1` or `v2` are only in that version
2. Start `bun run infra`, then run `bun install && bun run capture` in `tests/fingerprint` for JavaScript, or `bun run capture:languages` for the others, which takes the names of apps to run only those. That one needs Go, uv, Maven, Composer and Docker. The results go to `packages/core/evaluation`
3. Run `bun run eval:fingerprint`

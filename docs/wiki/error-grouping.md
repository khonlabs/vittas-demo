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
| Message | Values that belong to one occurrence, such as IDs, emails, IP addresses and quoted text, are replaced by the kind of value |
| Place | The app function at the top of the stack, without line numbers. If it is in a shared folder such as `lib` or `utils`, its caller counts too. `packages/core/src/stack` reads stacks of JavaScript, Go, Python, Java, PHP and .NET, and knows which lines belong to libraries |
| Route | Only used when no named function can be found |

Two exceptions:

- When no connection can be had, only the type and message count, because one outage or one full pool breaks every place that needs it. `NO_CONNECTION` has how Node.js, Bun, Go, Python, Java, PHP, .NET and the common drivers say it, such as `connect ECONNREFUSED ...`, `timeout exceeded when trying to connect` from `pg` and `sorry, too many clients already` from PostgreSQL
- `SyntaxError`, and `JSONDecodeError` in Python, ignore the message when the place or route is known, because the message depends on the input

## From errors to issues

`apps/worker/src/jobs/group-errors.ts` runs every 10 seconds. It reads all of `error_groups` and saves only the groups with something new. The rules for saving are in `apps/worker/src/issues.ts` and shared by every kind of issue.

- A resolved issue reopens when it happens after the moment it was marked as resolved. Old traces that arrive late don't count
- An ignored issue doesn't reopen, but still remembers when it was last seen
- The title and evidence follow the data for the first two hours, then stay fixed, so an AI explanation keeps pointing at the same evidence

The web app reads groups from ClickHouse and adds the status from `issue`. A new error therefore shows up before the worker has seen it.

## What the page adds

An error page answers four questions. `get_issue` gives the same to [AI assistants](assistants.md).

- **Did it hurt anyone?** The requests of the service with this error in the last 24 hours, and how many of them failed. An error that the app handled, or that happened after the answer, fails no request
- **Where does it happen?** The most common routes and versions with their share, which `apps/web/src/server/queries/occurrences.ts` counts, and the other environments that have the same error
- **Did it take the app down?** An error that nothing in the app caught has a notice at the top, because it ends the work of everyone and not of one request. Below the shares is the process of the latest one: the runtime, the machine and how long it had been running. See [Errors that end the app](adapters.md#errors-that-end-the-app)
- **What happened right before?** The last 20 logs of the latest request with this error. Outside a request, the logs that the same service wrote outside of requests in the minute before

## The suspected deploy

`suspectDeployOf` in `apps/worker/src/suspect-deploy.ts` blames a deploy only when all of this holds. Otherwise the cause is unknown.

- It brought the version that the error first happened on, in the same environment. When the app sends no version, it is the latest deploy before that
- The error happened within 24 hours after the deploy
- The quiet time before the deploy is longer than the time from the deploy to the error, so a rare error doesn't blame a deploy that happened to be close
- The first requests on the new version don't show that it was fine. When the same routes answered well for a while and then a certainly larger share failed with this error, something else started it, such as an external service

The last rule needs at least 5 errors, so a deploy can be named at first and cleared a little later. After two hours the suspect stays fixed, like the evidence.

An error that comes back after it was resolved follows the same rules, counted from the moment it was marked as resolved.

## Accuracy

`bun run eval:fingerprint` measures against 402 real errors from 61 causes. They come from running the Express, Fastify and NestJS apps in `tests/fingerprint` with a real PostgreSQL. Each app has two versions, with shifted line numbers and rearranged code. The whole set runs on both Node.js and Bun, because the two runtimes give different messages and stacks for the same code.

The method was tuned on the Express app only, then measured for the first time on the other two, which it had never seen (234 errors from 36 causes).

| Method | Precision | Recall | F1 |
| --- | --- | --- | --- |
| Type only | 54.6% | 100.0% | 70.6% |
| Type and exact message | 80.5% | 49.9% | 61.6% |
| Exact stack trace | 88.6% | 20.2% | 32.9% |
| Type and all app frames | 88.4% | 79.4% | 83.7% |
| Type and the top app frame | 85.7% | 93.7% | 89.5% |
| Vittas before tuning | 92.7% | 66.4% | 77.4% |
| **Vittas** | **94.4%** | **87.7%** | **90.9%** |

This table is from Node.js. On Bun, the Vittas method gets the same numbers in every column without any extra tuning. Including the app used for tuning, it gets 96.9%, 91.2% and 93.9% on both runtimes.

The numbers count pairs of errors. Precision is the share of pairs we grouped that really have the same cause. Recall is the share of pairs with the same cause that we grouped. `accuracy.test.ts` keeps the numbers from getting worse.

**Limits of these numbers.** The causes were planted by the authors of the sample apps and don't come from a real system. After the first measurement, the results of those two apps were not used to tune the method.

## What is still grouped wrongly

- Words that change but have no quotes and look like ordinary words, such as product names or time zones, are split into several groups
- Moving or renaming a function creates a new group
- A shared HTTP client outside a shared folder merges two destinations that fail in the same way
- Two databases of one service whose pools are both full become one group, because `pg` doesn't name the database
- Minified code has lost its function names. The SDK for Next.js [reads the source maps](adapters.md#nextjs) itself. For other bundlers we suggest running the app with `node --enable-source-maps`
- Bun leaves functions that end with `return other()` out of the stack, so the place moves to the caller, or the route is used
- Stacks of languages other than JavaScript, Go, Python, Java, PHP and .NET are not read, so the type, message and route are used
- The accuracy for Go, Python, Java, PHP and .NET was not measured. The samples above are all from JavaScript, and tests only prove that the right place is found in their stacks
- An error of Go has no stack of its own, so its place is the function that returned it. Two causes that pass through the same function differ only by their message

Changing the method changes the IDs of existing errors, and the status a team has set stays with the old group. Change as little as you can, and always measure first.

## Adding samples

1. Add a cause to an app in `tests/fingerprint`, and how to trigger it in `samples.ts`
2. Start `bun run infra`, then run `bun install && bun run capture` in that folder. The results go to `corpus.node.json` and `corpus.bun.json` in `packages/core/evaluation`
3. Run `bun run eval:fingerprint`

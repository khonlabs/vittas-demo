# 0064 An error says what it did

Status: accepted (2027-01-01)

## Context

Every exception that an SDK recorded became an open issue, and a message for teams with an alert on new errors. Most backends catch some of them on purpose: a call that is tried again, a lookup that falls back to a cache, an insert that finds its row already there, a pool that replaces a lost connection. All of their requests answered 200, and still each of them looked like a bug. A list that is half noise gets ignored, and then the real error in it is missed too.

The only thing we knew was `fw.uncaught`. That a request failed is not enough to tell the others apart, because a request can run into one error that it handled and then fail because of another.

## Decision

- The receiver works out the **impact** of every error from the whole trace: `background`, `handled`, `unknown`, `failed` or `uncaught`, in this order. An error is followed from the step that recorded it through the steps that failed because of it. It is handled when that ends before the request does
- An issue has the worst impact of its error, and it only goes up. When an error that was handled starts to fail requests, that is news like a new error
- Handled errors are open issues in a group of their own below the others. Background errors, which a library ran into outside of any request, have a tab of their own and are counted nowhere. Nothing is dropped
- What is not known counts as harm. An error that arrives without its request is `unknown` until the worker finds that request and it was fine
- `uncaught` is one of the values and no longer a column of its own, so an error can't say two things

## Alternatives

| Alternative | Why not |
| --- | --- |
| Handled means that the request was fine | A failed request would mark every error that it had handled before as the reason |
| Let the SDKs say it | Every adapter would need a way to know that a `catch` further up ran, and no runtime tells. The receiver sees the whole tree, so this works for every language and for SDKs that are installed already |
| Don't save handled errors | A fallback that is used for every request is worth knowing, and so is the first time it happened when it fails later |
| Hide handled errors in a tab too | They are errors in the code of the app or in something that it needs. Below the others they cost one look, and nobody opens a tab to find out what isn't urgent |
| A limit on how often a handled error may happen before it is news | Nobody can name a limit that fits every app. An alert on the failure rate or the response time notices when it matters |

## Consequences

- The migrations can't tell what the errors before them did, so those are `unknown` and their issues stay where they were. After someone resolves one, it comes back with its real impact
- An app that catches an error and answers with a failure on its own has an error that failed the request. That is what the caller saw
- Two errors within 5 ms, where the second is not made from the first, look like one that was thrown again. Then the first also counts as the reason
- Following an error takes time that grows with the depth of the trace, so it stops after 200 steps and the error counts as one that failed the request

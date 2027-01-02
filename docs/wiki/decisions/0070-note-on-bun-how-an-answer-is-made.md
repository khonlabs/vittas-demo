# 0070 Note on Bun how an answer is made

Status: accepted (2027-01-02). An exception to [ADR 0051](0051-never-replace-what-the-app-can-compare.md), which says that classes of the whole process are never changed

## Context

On Node.js a request ends when its answer has ended. On Bun it ended when the handler returned, unless the `content-type` said that the answer stays open. So the words of an AI as `text/plain`, or a long export, lost the queries and errors of everything after the first moment, and an export that broke halfway counted as a success.

To follow a stream, the SDK puts it inside another one. It must not do that with a text or a file, because Bun then sends them without their length, type or range. But Bun does not say which is which:

- `body` is a `ReadableStream` for every answer, and reading it changes the headers that Bun sends for a file
- `Bun.inspect` tells, but reads the whole body for it: 324 µs for 500 KB
- `body` of `Response.prototype` can't be replaced

## Decision

- **The SDK notes it when the app makes the answer.** On Bun, the global `Response`, `ReadableStream` and `TransformStream` become a `Proxy` of themselves that only writes down what was made, in a `WeakSet`. This is `bun-answers.ts`.
- **Only what the app goes on to make is followed**: a stream that it made, also through `pipeThrough` and `tee`, a generator, and the answer of a `fetch` that it passes on. Whatever the SDK is not sure about goes to Bun as it is, and its request ends when the handler returns.
- **An app can't tell.** `instanceof`, `constructor`, classes that extend them and their static methods work as before. `bodies.test.ts` in `packages/sdk-hono` compares the bytes of every kind of answer with and without the SDK.

## Consequences

- `new Response()` takes 0.2 µs longer. A request of a small app takes the same CPU as before.
- A long stream takes 25 to 55% more CPU to send, because every part goes through JavaScript.
- An answer that was made before the SDK started, or in a library with a `Response` of its own, is not followed.
- A file still ends its request when the handler returns.

## Alternatives not chosen

- **Following every answer whose body is a `ReadableStream`.** It includes every text that a framework puts into a new `Response`, which then loses its type and its length.
- **Following only known types.** That is what it was, and no list of types has `text/plain` or `text/csv` in it.

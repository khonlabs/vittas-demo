# 0051 Never replace what the app can compare

Status: accepted (2026-12-28)

## Context

To time a call, the SDK for JavaScript has to know when its result is ready. It used to put its own object in place of the result: a new `Promise` made with `.then`, a new `Observable`, or a `Proxy` around the function. That is easy, but an app can tell the difference:

- `return (this.loading ??= this.load())` gives everyone the same `Promise`, and the code that clears it compares the two.
- A failure that the app has handled on its own `Promise` is not handled on a new one, and ends the process. The other way round, listening to a `Promise` hides a failure that nobody handles.
- A query of Prisma, Knex or postgres.js starts at the first `then`. Asking early starts it, or starts a part of a larger query on its own.
- NestJS keeps something of its own on the `Observable` of a gRPC call.
- `emitter.off('paid', this.send)` finds nothing when `this.send` is another function than before.

We compared 35 apps with popular libraries, on Bun and Node.js, with and without the SDK. Most differences came from this.

## Decision

- **Only what nobody else has seen is replaced.** That is the `Promise` that an `async` function has just made.
- **Everything else stays the same object.** It gets a `then` or `subscribe` of its own, so the SDK hears about the first use and only listens from then on. A query or an `Observable` loses it at that moment. A `Promise` keeps it until it settles, because everyone who listens has to hear in the order in which they asked. Work that nobody uses ends together with the step around it. This is `promises.ts` and `unawaited.ts`.
- **A method is replaced on the class, before NestJS creates anything from it.** Classes that the whole process uses, such as those of Node.js and RxJS, are never changed. For an object that already exists, such as one from a factory, only the methods of its class count, and only when the source of the class and of the factory never use them as a value. The functions of a plain object stay as they are. `values.ts`, `built-in.ts` and `source.ts` decide this, and leave out what they are not sure about.
- **What an error means is decided by what the caller got**, and not by what passed through a step.

`same.test.ts` in `packages/sdk-nestjs` runs one app with and without the SDK and compares every answer. A case that was wrong once belongs in there.

## Consequences

- A step can be missing where the SDK is not sure. Its time counts in the step around it.
- The `Promise` of an `async` method settles one microtask later than without the SDK. For one that a method without `async` returned, `await` goes on three microtasks later, and a `.then` from the same turn hears before it. Until it settles, `Promise.resolve(promise)` makes a new one.
- A decorator that puts the function of a method in a list of its own has the one without timing. It works, but `===` with the method of an instance is false.
- A method that is timed takes more of the stack, so one that calls itself can go about a quarter as deep: 3,200 calls instead of 15,400 on Node.js. It also adds one line to the stack of an error.
- `Object.getOwnPropertyNames` lists the timed methods of a parent on the child as well, and those of an object from a factory on the object. `Object.keys` and `for...in` find the same as before.
- A `Promise` that never settles keeps the context of everyone who waits for it. An app that does this in every request, as in `Promise.race([work, whenStopped])`, keeps about 4 KB for each instead of 0.4 KB. Every tracer that uses `AsyncLocalStorage` has this.
- `useValue: { send: async () => {} }` has no steps unless the app asks for them with `traceService`.
- Reading the source of a class happens once for each class, when the app starts.

## Alternatives not chosen

- **A second listener on the `Promise` instead of one that follows.** Nothing would be later, but Node.js only lists the callers of an error when each `Promise` has a single listener. The log of the app would lose them, and Vittas would no longer know which part of the app made the query that failed.
- **`async_hooks` to see when a `Promise` settles.** It slows down every `Promise` in the process, and does nothing on Bun.
- **A `Proxy` around every service.** It breaks private fields, costs three times as much for a call, and adds two lines to every stack.
- **Only trace what has a decorator.** It would be safe, but most of what makes a request slow would have no name.

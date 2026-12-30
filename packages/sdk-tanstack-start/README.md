# @vittas/tanstack-start

Sends every step of a [TanStack Start](https://tanstack.com/start) app to Vittas: middleware, guards, `beforeLoad`, loaders, server functions, server routes, the drawing of pages, services, database queries and outgoing requests. Also sends its logs and metrics. Works with Start 1.169 or later on React, on Bun and on Node.js 22.15 or later. Requests that the app makes with `fetch` need Bun 1.5 or later.

Create `src/server.ts`, or wrap what yours exports:

```ts
import handler from '@tanstack/react-start/server-entry'
import { vittas } from '@vittas/tanstack-start'

export default vittas(handler)
```

`vittas()` reads the address and API key from the `.env` you copied from the Connect page, so there is nothing else to fill in. Bun reads that file by itself. On Node.js, start what you built with `node --env-file=.env .output/server/index.mjs`. To see `vite dev` on Node.js too, put `process.loadEnvFile()` at the top of `vite.config.ts`.

It needs a server that keeps running, with or without Nitro. On Cloudflare Workers it does nothing.

## Names in a trace

| What | Its name |
| --- | --- |
| A server function | The name of its variable, such as `getOrder`. When the browser calls it, the route is `/_serverFn/server/orders/getOrder` |
| Middleware, `beforeLoad` and `loader` | The name of the function, if it has one |
| Without a name | `request middleware`, `beforeLoad /_authed`, `loader /orders/$orderId` |
| A server route | `GET /api/orders/$orderId` |
| Drawing a page | `page /orders/$orderId` |

So give your middleware a name.

```ts
createMiddleware().server(async function checkSession({ next }) { /* ... */ })
```

A name such as `checkSession` or `requireAdmin` says that it is a guard. When the guess is wrong, say it yourself: `vittas(handler, { layers: { checkStock: 'middleware' } })`.

## Errors that show your own code

A build puts your code into files with new names, and those change with every deploy. Turn on source maps for the server, and an error shows the file and line that you wrote, and stays the same issue after a deploy. The browser gets none of them.

```ts
export default defineConfig({
  plugins: [tanstackStart(), nitro({ sourcemap: true }), viteReact()],
  environments: { ssr: { build: { sourcemap: true } } },
})
```

## What counts as a failure

- `redirect()`, `notFound()` and a `Response` that you throw are answers, not errors
- Start answers with status 200 when a server function fails, and when a part of a page fails after the first part was sent. Both count as failures
- Input that the validator of the called function refused is no failure. The step says which field was wrong, never what was sent
- Any other error counts, also `throw new Error('Too young')` in a validator of your own. When the caller is to blame, call `setResponseStatus(400)` before you throw it

## See the service layer

```ts
import { traceService } from '@vittas/tanstack-start'

export const orders = traceService({ find, create }, 'orders') // object
traceService(OrderService) // classes, including static methods
```

The browser loads a file with server functions too. There the SDK is a few lines that do nothing.

## Background jobs and queues

```ts
import { traceJob, traceQueue } from '@vittas/tanstack-start'

// Jobs of BullMQ continue the trace of the request that added them
export const receipts = traceQueue(new Queue('receipts'))

new Worker('receipts', traceJob('receipts', async (job) => { /* ... */ }))
```

A process without a web server calls `startVittas()` once first.

## GraphQL

```ts
import { traceGraphQL } from '@vittas/tanstack-start'

const schema = traceGraphQL(makeExecutableSchema({ typeDefs, resolvers }))
```

Every operation becomes its own route, such as `query Feed`, with a step for each resolver that takes time. An error of a resolver counts as a failure, although the answer has status 200. Works with every server that is built on `graphql`, such as Apollo Server and GraphQL Yoga.

## Databases it sees by itself

`Bun.sql`, `Bun.redis`, `pg` (see below with Nitro), `postgres` 4, `mysql2` 3.20, `ioredis` 5.11 and `redis` 5.12 or later, plus ORMs built on them such as Drizzle and TypeORM. For other databases, wrap the service that calls them with `traceService`.

Nitro puts every library into the files it makes, and the SDK can't find `pg` in there. Tell Nitro to keep it as it is: `nitro({ traceDeps: ['pg'] })`. The others work either way.

## Logs

What your app writes with `console` and [pino](https://getpino.io) 9.10 or later shows up in Vittas, at the step of the request that wrote it. Your terminal looks the same as before.

Other loggers need their own OpenTelemetry transport, such as `@opentelemetry/winston-transport` for winston. It sends through this SDK, without an address or a key.

To send no logs, use `vittas(handler, { logs: false })` or set `OTEL_LOGS_EXPORTER=none`.

## Metrics

The memory, processor use and event loop delay of your app are sent every 30 seconds. Add your own numbers to them:

```ts
import { counter, gauge, histogram } from '@vittas/tanstack-start'

const ordersCreated = counter('orders.created', { description: 'Orders that were paid' })
const emailDuration = histogram('email.duration', { unit: 'ms' })
gauge('queue.length', () => queue.length)

ordersCreated.add(1, { plan: 'pro' })
emailDuration.record(84)
```

What you send with a number, such as `plan`, splits it into one line for each value. Use only what has a few possible values, never the ID of a user or an order.

To send no metrics, use `vittas(handler, { metrics: false })` or set `OTEL_METRICS_EXPORTER=none`.

## The version of your app

Vittas compares requests before and after each deploy, so it has to know when the code is new. The SDK finds out by itself:

- On Coolify, Railway, Render and Heroku, and in an app that runs from a git checkout, the version is the commit
- Anywhere else it is an ID made from the files of your app, such as `build a1b2c3d`. It changes with your JavaScript, TypeScript, `package.json` or lockfile. A deploy that only changes something else, such as `.env`, does not count as a new version

This works in a container or with `NODE_ENV=production`, so what you change on your own machine is not a deploy. To name a version yourself, set `OTEL_RESOURCE_ATTRIBUTES=service.version=...` with every deploy.

## When your app crashes

An error that nothing catches is sent before the process ends, with the last logs and steps. Your app still ends the way it does without the SDK.

Errors also say on which machine they happened, on which version of Node.js or Bun, and how long the app had been running.

## Data it never collects

Bodies, headers, query strings, values in SQL and Redis keys never leave the app, unless your app writes them to its log.

A log is sent the way your app wrote it. Values that are named like a password, token, cookie or key are replaced with `[Redacted]`, but the SDK cannot recognize other private data. An email address in an error, or in a line at level `error` and above, is always a `?`, also one that you wrote yourself, such as `Contact ?`, because the SDK cannot tell it from one of a customer.

# @vittas/nextjs

Sends every step of a [Next.js](https://nextjs.org) 15 or 16 app to Vittas: the proxy, pages, route handlers, server actions, services, database queries and outgoing requests. Also sends its logs and metrics. Works with the App Router and the Pages Router, on Node.js 22.15 or later and on Bun. Requests that the app makes with `fetch` need Bun 1.5 or later.

Create `instrumentation.ts` next to your `app` folder. When `app` is inside `src`, this file goes into `src` too.

```ts
import { vittas } from '@vittas/nextjs'

export const { register, onRequestError } = vittas()
```

`vittas()` reads the address and API key from the `.env` you copied from the Connect page, so there is nothing else to fill in. When your app builds in a container, these variables are only needed when it runs.

An app that has these functions already gives them to `vittas()`, and they run as before:

```ts
export const { register, onRequestError } = vittas({
  async register() { /* ... */ },
  onRequestError(error, request, context) { /* ... */ },
})
```

## What shows up in a trace

- `proxy.ts`, or `middleware.ts` when it runs on Node.js
- Pages, layouts and components of the server as one step, with their queries, requests and services inside
- Route handlers, API routes, `getServerSideProps`, `getStaticProps`, and `generateMetadata` when it takes 1 ms or longer
- Server actions, from Next.js 15.1. A call from JavaScript has the name of the function, and a form that is sent without it says `server action`
- Work in `after()`, under the page or handler that asked for it. An error there fails that step, and not the request, which itself went well
- A page that is made again after its caller got an older one. When that fails, the error is one of its own, because the request went well

`redirect()`, `notFound()` and the like are not errors. An error in a part of a page that is streamed later fails the request, although the answer has status 200.

The files that `next build` makes, such as `/_next/static`, are left out. They run no code of your app.

## Where an error happened

Next.js puts your files together and gives functions new names. The SDK reads the source maps next to the built files, so an error says `app/orders/[id]/page.tsx:23` and stays the same issue after the next deploy. They never leave your server.

- **Next.js 16** makes them by itself
- **Next.js 15**, or 16 with webpack, needs one setting in `next.config.ts`: `experimental: { serverSourceMaps: true }`
- **`output: 'standalone'`** leaves them out. Copy them in your Dockerfile, next to the line for `.next/static`:

```dockerfile
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/.next/server ./.next/server
```

Without them everything else still works, but errors point to the built files.

## See the service layer

```ts
import { traceService } from '@vittas/nextjs'

export const orders = traceService({ find, create }, 'orders') // object
traceService(OrderService, 'OrderService') // classes, including static methods
```

The name is for the steps. `next build` takes away the names of classes, so without it they would only say `find`.

A file that the browser gets as well can use it too. There it does nothing.

## Background jobs and queues

```ts
import { traceJob, traceQueue } from '@vittas/nextjs'

// Jobs of BullMQ continue the trace of the request that added them
export const receipts = traceQueue(new Queue('receipts'))

new Worker('receipts', traceJob('receipts', async (job) => { /* ... */ }))
cron.schedule('0 * * * *', traceJob('hourly report', sendReport))
```

A process without Next.js calls `startVittas()` once first.

## GraphQL

```ts
import { traceGraphQL } from '@vittas/nextjs'

const schema = traceGraphQL(makeExecutableSchema({ typeDefs, resolvers }))
```

Every operation becomes its own route, such as `query Feed`, with a step for each resolver that takes time. An error of a resolver counts as a failure, although the answer has status 200. Works with every server that is built on `graphql`, such as Apollo Server and GraphQL Yoga.

## Rejected requests

When Zod, Valibot, Joi or Yup throws its error out of a service, the step says which fields were wrong and which rules they broke, such as `amount: Expected number`. What the caller sent never leaves the app.

## Databases it sees by itself

`Bun.sql`, `Bun.redis`, `pg`, `postgres` 4, `mysql2` 3.20, `ioredis` 5.11 and `redis` 5.12 or later, plus ORMs built on them such as Drizzle and TypeORM. For other databases, wrap the service that calls them with `traceService`.

## Logs

What your app writes with `console` and [pino](https://getpino.io) 9.10 or later shows up in Vittas, at the step of the request that wrote it. Your terminal looks the same as before.

Other loggers need their own OpenTelemetry transport, such as `@opentelemetry/winston-transport` for winston. It sends through this SDK, without an address or a key.

To send no logs, use `vittas({ logs: false })` or set `OTEL_LOGS_EXPORTER=none`.

## Metrics

The memory, processor use and event loop delay of your app are sent every 30 seconds. Add your own numbers to them:

```ts
import { counter, gauge, histogram } from '@vittas/nextjs'

const ordersCreated = counter('orders.created', { description: 'Orders that were paid' })
const emailDuration = histogram('email.duration', { unit: 'ms' })
gauge('queue.length', () => queue.length)

ordersCreated.add(1, { plan: 'pro' })
emailDuration.record(84)
```

What you send with a number, such as `plan`, splits it into one line for each value. Use only what has a few possible values, never the ID of a user or an order.

To send no metrics, use `vittas({ metrics: false })` or set `OTEL_METRICS_EXPORTER=none`.

## The version of your app

Vittas compares requests before and after each deploy, so it has to know when the code is new. The SDK finds out by itself:

- On Coolify, Railway, Render and Heroku, and in an app that runs from a git checkout, the version is the commit
- Anywhere else it is an ID made from the files of your app, such as `build a1b2c3d`. Every `next build` writes files that are a little different, so each one counts as a new version

To name a version yourself, set `OTEL_RESOURCE_ATTRIBUTES=service.version=...` with every deploy.

## With your own OpenTelemetry

An app that sets up its own OpenTelemetry, such as with Sentry or `@vercel/otel`, keeps it. Do that in the `register` that you give to `vittas()`, and wait for it there. One that starts later finds the place of OpenTelemetry taken and gets nothing.

```ts
import * as Sentry from '@sentry/nextjs'

export const { register, onRequestError } = vittas({
  async register() {
    if (process.env.NEXT_RUNTIME === 'nodejs') await import('./sentry.server.config')
  },
  onRequestError: Sentry.captureRequestError,
})
```

`@vercel/otel` and the Node.js SDK of OpenTelemetry read the same `OTEL_EXPORTER_OTLP_*` variables as Vittas. When these have the values of the Connect page, both send there and every request counts twice. Give Vittas its own instead:

```ts
vittas({ endpoint: process.env.VITTAS_ENDPOINT, apiKey: process.env.VITTAS_API_KEY })
```

## What it can't see

- **Code on the Edge runtime.** That is `middleware.ts` in Next.js 15 unless it has `runtime: 'nodejs'`, and routes with `runtime = 'edge'`. The SDK needs Node.js or Bun, and does nothing there
- **Platforms that stop your code after each answer**, such as Vercel. The SDK sends in the background, and is made for a server that keeps running
- **The first moment after the start.** Next.js says that it is ready before it has run `instrumentation.ts`. A request that comes in between has no trace, but its errors are sent
- **Code in the browser.** Client components only count while the server renders them

With a `proxy.ts`, `headers()` shows a `traceparent` that is ours, as with every OpenTelemetry.

## When your app crashes

An error that nothing catches is sent before the process ends, with the last logs and steps. Your app still ends the way it does without the SDK.

Errors also say on which machine they happened, on which version of Node.js or Bun, and how long the app had been running.

## Data it never collects

Bodies, headers, query strings, values in SQL and Redis keys never leave the app, unless your app writes them to its log.

A log is sent the way your app wrote it. Values that are named like a password, token, cookie or key are replaced with `[Redacted]`, but the SDK cannot recognize other private data. An email address in an error, or in a line at level `error` and above, is always a `?`, also one that you wrote yourself, such as `Contact ?`, because the SDK cannot tell it from one of a customer.

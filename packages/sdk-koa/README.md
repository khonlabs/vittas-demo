# @vittas/koa

Sends every step of a [Koa](https://koajs.com) 2.13 or 3 app to Vittas: middleware, guards, body parsers, handlers, services, database queries and outgoing requests. Also sends its logs and metrics. Works on Bun and on Node.js 22.15 or later. Requests that the app makes with `fetch` need Bun 1.5 or later.

```ts
import Router from '@koa/router'
import { vittas } from '@vittas/koa'
import Koa from 'koa'

const app = vittas(new Koa())
const router = new Router()

router.get('/', (ctx) => {
  ctx.body = 'Hello'
})

app.use(router.routes())
app.listen(3000)
```

`vittas()` reads the address and API key from the `.env` you copied from the Connect page, so there is nothing else to fill in. Call it before `app.listen()` or `app.callback()`.

Routes and handlers are seen in `@koa/router` 10 or later and `koa-router` 10 or later. It does not matter where you add them, also with `koa-mount` or `koa-compose`. With another router, all of it is one step. The middleware of an app that you add with `koa-mount` is hidden from the app around it, so wrap that one with `vittas()` too.

With `routing-controllers`, set `defaultErrorHandler: false`. Otherwise it answers errors by itself, and a failed request shows no error.

## Names in a trace

Functions show up with their own names, so give your middleware one.

```ts
app.use(async function checkSession(ctx, next) { /* ... */ })
```

A name such as `checkSession` or `requireAdmin` says that it is a guard. When the guess is wrong, say it yourself: `vittas(new Koa(), { layers: { checkStock: 'middleware' } })`. Functions without a name are only sent when they take 1 ms or longer. Functions that you join with `koa-compose` yourself are one step, because it hides them. Only a router among them is seen.

## See the service layer

```ts
import { traceService } from '@vittas/koa'

export const orders = traceService({ find, create }, 'orders') // object
traceService(OrderService) // classes, including static methods
```

## Background jobs and queues

```ts
import { traceJob, traceQueue } from '@vittas/koa'

// Jobs of BullMQ continue the trace of the request that added them
export const receipts = traceQueue(new Queue('receipts'))

new Worker('receipts', traceJob('receipts', async (job) => { /* ... */ }))
cron.schedule('0 * * * *', traceJob('hourly report', sendReport))
```

A process without a web server calls `startVittas()` once first.

## GraphQL

```ts
import { traceGraphQL } from '@vittas/koa'

const schema = traceGraphQL(makeExecutableSchema({ typeDefs, resolvers }))
```

Every operation becomes its own route, such as `query Feed`, with a step for each resolver that takes time. An error of a resolver counts as a failure, although the answer has status 200. Works with every server that is built on `graphql`, such as Apollo Server and GraphQL Yoga.

## Rejected requests

When Zod, Valibot, Joi or Yup rejects a request, the step says which fields were wrong and which rules they broke, such as `amount: Expected number`. What the caller sent never leaves the app.

This needs the validator to throw its error, which the first function of your app then turns into an answer.

## Databases it sees by itself

`Bun.sql`, `Bun.redis`, `pg`, `postgres` 4, `mysql2` 3.20, `ioredis` 5.11 and `redis` 5.12 or later, plus ORMs built on them such as Drizzle and TypeORM. For other databases, wrap the service that calls them with `traceService`.

## Logs

What your app writes with `console` and [pino](https://getpino.io) 9.10 or later shows up in Vittas, at the step of the request that wrote it. Your terminal looks the same as before.

Other loggers need their own OpenTelemetry transport, such as `@opentelemetry/winston-transport` for winston. It sends through this SDK, without an address or a key.

To send no logs, use `vittas(new Koa(), { logs: false })` or set `OTEL_LOGS_EXPORTER=none`.

## Metrics

The memory, processor use and event loop delay of your app are sent every 30 seconds. Add your own numbers to them:

```ts
import { counter, gauge, histogram } from '@vittas/koa'

const ordersCreated = counter('orders.created', { description: 'Orders that were paid' })
const emailDuration = histogram('email.duration', { unit: 'ms' })
gauge('queue.length', () => queue.length)

ordersCreated.add(1, { plan: 'pro' })
emailDuration.record(84)
```

What you send with a number, such as `plan`, splits it into one line for each value. Use only what has a few possible values, never the ID of a user or an order.

To send no metrics, use `vittas(new Koa(), { metrics: false })` or set `OTEL_METRICS_EXPORTER=none`.

## The version of your app

Vittas compares requests before and after each deploy, so it has to know when the code is new. The SDK finds out by itself:

- On Coolify, Railway, Render and Heroku, and in an app that runs from a git checkout, the version is the commit
- Anywhere else it is an ID made from the files of your app, such as `build a1b2c3d`. It changes with your JavaScript, TypeScript, `package.json` or lockfile. A deploy that only changes something else, such as `.env`, does not count as a new version

This works in a container or with `NODE_ENV=production`, so what you change on your own machine is not a deploy. To name a version yourself, set `OTEL_RESOURCE_ATTRIBUTES=service.version=...` with every deploy.

## Errors that show your own code

A bundler puts your code into one file and can give its functions new names, and both change with a deploy. The SDK reads the source maps next to the built files, so an error shows the file, line and function that you wrote, and stays the same issue after the next deploy. The maps never leave your server.

| Build | What turns them on |
| --- | --- |
| `esbuild`, `tsup` | `--sourcemap` |
| webpack | `devtool: 'source-map'` |
| `bun build` | `--sourcemap=linked`, and `--keep-names` next to `--minify` |
| `bun build --compile` | `--sourcemap`, and `--keep-names` next to `--minify` |

Put the `.map` files next to the `.js` files on your server. Maps inside the `.js` files and those above 32 MB are not read. Without a bundler everything works as it is.

`node --enable-source-maps` is not needed. With a minified build, leave it out, because it keeps the SDK from finding the names of your classes.

## When your app crashes

An error that nothing catches is sent before the process ends, with the last logs and steps. Your app still ends the way it does without the SDK.

Errors also say on which machine they happened, on which version of Node.js or Bun, and how long the app had been running.

## Data it never collects

Bodies, headers, query strings, values in SQL and Redis keys never leave the app, unless your app writes them to its log.

A log is sent the way your app wrote it. Values that are named like a password, token, cookie or key are replaced with `[Redacted]`, but the SDK cannot recognize other private data. An email address in an error, or in a line at level `error` and above, is always a `?`, also one that you wrote yourself, such as `Contact ?`, because the SDK cannot tell it from one of a customer.
